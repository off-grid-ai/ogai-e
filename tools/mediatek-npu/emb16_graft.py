"""End each embedder signature in a QUANTIZE to the int16 params of the main model's matching `embeddings` input.

Usage: emb16_graft.py <unpacked-litertlm-dir>
Reads the prefill_decode section (prefill_<N> and decode signatures) for the `embeddings` input quantization, then
rewrites the embedder section in place: the float output is renamed `embeddings_float` and a new int16 `embeddings`
tensor, produced by QUANTIZE, becomes the signature output. Mirrors Google's own Gemma3 MT6989 embedder.
"""

import glob
import sys

import flatbuffers
from ai_edge_litert import schema_py_generated as S

QUANTIZE = S.BuiltinOperator.QUANTIZE


def load(path, inline=False):
    buf = open(path, "rb").read()
    m = S.ModelT.InitFromObj(S.Model.GetRootAs(buf, 0))
    if inline:  # weights stored after the flatbuffer (offset/size) would be lost on repack: pull them inline.
        import numpy as np
        for b in m.buffers:
            if b.offset and b.offset > 1:
                b.data = np.frombuffer(buf[b.offset : b.offset + b.size], np.uint8).copy()
                b.offset, b.size = 0, 0
    return m


def save(model, path):
    b = flatbuffers.Builder(1024)
    b.Finish(model.Pack(b), file_identifier=b"TFL3")
    open(path, "wb").write(b.Output())


def sig_tensor(model, key, name, outputs):
    for sd in model.signatureDefs:
        if sd.signatureKey.decode() == key:
            for tm in sd.outputs if outputs else sd.inputs:
                if tm.name.decode() == name:
                    return sd, model.subgraphs[sd.subgraphIndex], tm
    raise SystemExit(f"FATAL: {key}/{name} not found")


def main(d):
    main_path = glob.glob(f"{d}/*prefill_decode*.tflite")[0]
    emb_path = glob.glob(f"{d}/*embedder*.tflite")[0]
    mm, em = load(main_path), load(emb_path, inline=True)
    keys = [sd.signatureKey.decode() for sd in mm.signatureDefs]
    prefill = [k for k in keys if k.startswith("prefill_")]
    pairs = [(f"prefill_embedder_{k.split('_', 1)[1]}", k) for k in prefill] + [("decode_embedder", "decode")]
    codes = [max(c.builtinCode, c.deprecatedBuiltinCode) for c in em.operatorCodes]
    if QUANTIZE in codes:
        qidx = codes.index(QUANTIZE)
    else:
        oc = S.OperatorCodeT()
        oc.builtinCode, oc.deprecatedBuiltinCode, oc.version = QUANTIZE, QUANTIZE, 1
        em.operatorCodes.append(oc)
        qidx = len(em.operatorCodes) - 1
    for ekey, mkey in pairs:
        _, msg, mtm = sig_tensor(mm, mkey, "embeddings", outputs=False)
        mt = msg.tensors[mtm.tensorIndex]
        if mt.type != S.TensorType.INT16 or mt.quantization is None:
            raise SystemExit(f"FATAL: main {mkey} embeddings is not int16-quantized (type {mt.type})")
        _, esg, etm = sig_tensor(em, ekey, "embeddings", outputs=True)
        ft = esg.tensors[etm.tensorIndex]
        if ft.type != S.TensorType.FLOAT32:
            raise SystemExit(f"FATAL: embedder {ekey} output is not float32 (already grafted?)")
        ft.name = b"embeddings_float"
        qt = S.TensorT()
        qt.shape, qt.type, qt.name = list(ft.shape), S.TensorType.INT16, b"embeddings"
        qt.shapeSignature = list(ft.shapeSignature) if ft.shapeSignature is not None else None
        q = S.QuantizationParametersT()
        q.scale, q.zeroPoint = list(mt.quantization.scale), list(mt.quantization.zeroPoint)
        q.quantizedDimension = mt.quantization.quantizedDimension
        qt.quantization = q
        bufT = S.BufferT()
        em.buffers.append(bufT)
        qt.buffer = len(em.buffers) - 1
        esg.tensors.append(qt)
        new = len(esg.tensors) - 1
        op = S.OperatorT()
        op.opcodeIndex, op.inputs, op.outputs = qidx, [etm.tensorIndex], [new]
        esg.operators.append(op)
        esg.outputs = [new if o == etm.tensorIndex else o for o in esg.outputs]
        etm.tensorIndex = new
        print(f"{ekey}: QUANTIZE -> int16 scale={q.scale[0]:.6g} zp={q.zeroPoint[0]} (from {mkey})")
    save(em, emb_path)


if __name__ == "__main__":
    main(sys.argv[1])
