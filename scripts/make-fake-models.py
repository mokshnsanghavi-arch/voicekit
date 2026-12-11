"""Builds small stand-in model files for the end-to-end tests.

The fake Kokoro has the same file names, inputs and outputs as the real
onnx-community/Kokoro-82M-v1.0-ONNX, so kokoro-js and transformers.js load and
run it exactly as they would the real model, but it outputs a quiet tone
(50 ms per input token) instead of speech. scripts/fake-hf.mjs serves these
files padded to the real sizes from the model registry.

Run: python3 scripts/make-fake-models.py   (needs: pip install onnx)
"""
import json
import math
from pathlib import Path

import onnx
from onnx import TensorProto, helper

ROOT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "fake-hf"


def kokoro():
    out = ROOT / "onnx-community" / "Kokoro-82M-v1.0-ONNX"
    (out / "onnx").mkdir(parents=True, exist_ok=True)

    # Tokenizer: one token per character, wrapped in "$" like Kokoro's.
    symbols = list("$;:,.!?¡¿—…\"«»“” ()-'") + list("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz") + list(
        "ɑɐɒæɓʙβɔɕçɗɖðʤəɘɚɛɜɝɞɟʄɡɠɢʛɦɧħɥʜɨɪʝɭɬɫɮʟɱɯɰŋɳɲɴøɵɸθœɶʘɹɺɾɻʀʁɽʂʃʈʧʉʊʋⱱʌɣɤʍχʎʏʑʐʒʔʡʕʢǀǁǂǃˈˌːˑʼʴʰʱʲʷˠˤ˞↓↑→↗↘ᵻᵊʣʥʦʨᵝꭧ̃"
    )
    vocab = {}
    for s in symbols:
        vocab.setdefault(s, len(vocab))
    tokenizer = {
        "version": "1.0",
        "truncation": {"direction": "Right", "max_length": 512, "strategy": "LongestFirst", "stride": 0},
        "padding": None,
        "added_tokens": [{"id": 0, "content": "$", "single_word": False, "lstrip": False, "rstrip": False, "normalized": False, "special": True}],
        "normalizer": {"type": "Replace", "pattern": {"Regex": "[^" + "".join(sorted(set(symbols) - {"$"})).replace("\\", "\\\\").replace("]", "\\]").replace("-", "\\-") + "]"}, "content": ""},
        "pre_tokenizer": {"type": "Split", "pattern": {"Regex": ""}, "behavior": "Isolated", "invert": False},
        "post_processor": {
            "type": "TemplateProcessing",
            "single": [{"SpecialToken": {"id": "$", "type_id": 0}}, {"Sequence": {"id": "A", "type_id": 0}}, {"SpecialToken": {"id": "$", "type_id": 0}}],
            "pair": [{"Sequence": {"id": "A", "type_id": 0}}, {"Sequence": {"id": "B", "type_id": 1}}],
            "special_tokens": {"$": {"id": "$", "ids": [0], "tokens": ["$"]}},
        },
        "decoder": None,
        "model": {"vocab": vocab},
    }
    (out / "tokenizer.json").write_text(json.dumps(tokenizer, ensure_ascii=False))
    (out / "tokenizer_config.json").write_text(json.dumps({"model_max_length": 512, "pad_token": "$", "tokenizer_class": "PreTrainedTokenizer"}))
    (out / "config.json").write_text(json.dumps({"model_type": "style_text_to_speech_2"}))

    # Graph: waveform = 0.15 * sin(2*pi*220*t/24000), length = tokens * 1200 samples.
    ids = helper.make_tensor_value_info("input_ids", TensorProto.INT64, [1, "sequence_length"])
    style = helper.make_tensor_value_info("style", TensorProto.FLOAT, [1, 256])
    speed = helper.make_tensor_value_info("speed", TensorProto.FLOAT, [1])
    wave = helper.make_tensor_value_info("waveform", TensorProto.FLOAT, ["num_samples"])
    c = lambda name, dtype, vals, dims=(): helper.make_tensor(name, dtype, list(dims), vals)
    nodes = [
        helper.make_node("Shape", ["input_ids"], ["n"], start=1, end=2),
        helper.make_node("Cast", ["n"], ["nf"], to=TensorProto.FLOAT),
        helper.make_node("Mul", ["nf", "per_token"], ["mf"]),
        helper.make_node("Div", ["mf", "speed"], ["mf2"]),
        helper.make_node("Floor", ["mf2"], ["mf3"]),
        helper.make_node("Squeeze", ["mf3", "axis0"], ["limit"]),
        helper.make_node("Range", ["zero", "limit", "one"], ["t"]),
        helper.make_node("Mul", ["t", "omega"], ["phase"]),
        helper.make_node("Sin", ["phase"], ["s"]),
        helper.make_node("Mul", ["s", "amp"], ["waveform"]),
    ]
    inits = [
        c("per_token", TensorProto.FLOAT, [1200.0], [1]),
        c("axis0", TensorProto.INT64, [0], [1]),
        c("zero", TensorProto.FLOAT, [0.0]),
        c("one", TensorProto.FLOAT, [1.0]),
        c("omega", TensorProto.FLOAT, [2 * math.pi * 220 / 24000]),
        c("amp", TensorProto.FLOAT, [0.15]),
    ]
    graph = helper.make_graph(nodes, "fake_kokoro", [ids, style, speed], [wave], inits)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], producer_name="voicekit-tests")
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, out / "onnx" / "model.onnx")
    print("wrote", out)


if __name__ == "__main__":
    kokoro()
