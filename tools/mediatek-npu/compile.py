"""Compile a quantized split-cache .litertlm for a MediaTek NPU, as export_hf's last stage does.

Usage: compile.py <in.litertlm> <out.litertlm> [soc_model, default MT6989]
"""

import sys

from litert_torch.generative.export_hf.experimental.litert_lm_npu_compiler.litert_lm_npu_compiler import (
    compile_litertlm,
)

src, dst = sys.argv[1], sys.argv[2]
soc = sys.argv[3] if len(sys.argv) > 3 else "MT6989"
compile_litertlm(
    input_litertlm=src,
    output_litertlm=dst,
    backend="mediatek",
    soc_model=soc,
    compile_configs=None,
    overwrite=True,
)
print("COMPILE OK", dst)
