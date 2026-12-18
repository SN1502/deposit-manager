# Tuning the on-device model for Deposit Manager

The app's AI is a small open model (Qwen3.5 0.8B) running on the phone. The app already wraps it in rules, fixed JSON formats and number checks.
This folder makes a **tuned copy** of that same model that is better at the app's three jobs:

1. reading a question (English / Tamil / Tanglish, including follow-ups like "and Appa?") into the app's query JSON,
2. reading a typed deposit or receipt text into the deposit JSON,
3. wording the short answer from the app's own facts.

It is still Qwen underneath — it is not a new model built from scratch.

## Files
- `gen_data.js` — makes the practice data (invented families only). It calls the app's own prompt builders, so the training prompts are the real ones.
  `node tools/finetune/gen_data.js web/src/js /tmp/ft` → `train.jsonl` (≈6,600 examples), `eval.jsonl`, `handwritten.jsonl` (20 real-life questions no template made).
- `DepositModel_Finetune.ipynb` — the Google Colab notebook (T4 GPU, about 1–2 hours). It clones this repo, makes the data, measures the model before, tunes it (LoRA),
  measures again, and exports one `DepositModel-Qwen3.5-0.8B-Q4_K_M.gguf` (about 530 MB).

## Using it
Open the notebook in Colab (File → Open notebook → GitHub → `SN1502/deposit-manager`, branch `ai-assistant`), set a T4 GPU, Run all, download the `.gguf`,
then in the app: Settings → AI assistant → Manage → Your own model file → Choose a .gguf file → Use.

## Status — read this
- The data generator is tested here (output checked, each question's JSON re-checked against the app's own cleaning rules).
- The notebook could **not** be run in the build workspace (no GPU, and Hugging Face is blocked), so it is written from Unsloth's published Qwen3.5 recipe but untried end to end.
  If a cell fails, send the error text; the likeliest trouble spots are the install cell (library versions) and the GGUF export cell.
- Only the **hand-written** score in the notebook shows real improvement. The "practice" score uses the same phrasings as training and will look high regardless.
- The tuned file is only worth keeping if it beats the normal Qwen model on your own questions. Keep both installed and compare.
