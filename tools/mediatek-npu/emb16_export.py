"""litert-torch export_hf with the main model's `embeddings` input quantized (int16) like every other input, instead
of left float32. Pair with emb16_graft.py, which ends the float embedder in a QUANTIZE to the same int16 params, so
embedder -> prefill/decode hands over int16 as in Google's own Gemma3 MT6989 file."""
import sys
from litert_torch.cli import main
from litert_torch.generative.export_hf.experimental.calib import quant_utils
_orig = quant_utils.get_custom_materialize_input
def get_custom_materialize_input(regex):
    if regex == ".*embeddings":
        print("--- emb16_export: quantizing the embeddings input too")
        regex = ""
    return _orig(regex)
quant_utils.get_custom_materialize_input = get_custom_materialize_input
sys.argv = ["litert-torch", *sys.argv[1:]]
sys.exit(main())
