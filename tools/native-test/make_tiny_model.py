# Builds a tiny random-weight Qwen2 model (real Qwen2 tokenizer + chat template) for engine tests.
import sys
import numpy as np
sys.path.insert(0, sys.argv[1])  # path to llama.cpp/gguf-py
import gguf

vocab_path, out_path = sys.argv[2], sys.argv[3]
r = gguf.GGUFReader(vocab_path)

def field_value(f):
    t = f.types[0]
    if t == gguf.GGUFValueType.ARRAY:
        if f.types[1] == gguf.GGUFValueType.STRING:
            return [bytes(f.parts[i]).decode('utf-8', errors='replace') for i in f.data]
        return [f.parts[i].tolist()[0] for i in f.data]
    if t == gguf.GGUFValueType.STRING:
        return bytes(f.parts[f.data[0]]).decode('utf-8')
    return f.parts[f.data[0]].tolist()[0]

w = gguf.GGUFWriter(out_path, 'qwen2')
n_vocab = len(r.fields['tokenizer.ggml.tokens'].data)
n_embd, n_head, n_head_kv, n_ff, n_layer = 64, 4, 2, 128, 2
w.add_name('tiny-test')
w.add_context_length(2048)
w.add_embedding_length(n_embd)
w.add_block_count(n_layer)
w.add_feed_forward_length(n_ff)
w.add_head_count(n_head)
w.add_head_count_kv(n_head_kv)
w.add_rope_freq_base(1000000.0)
w.add_layer_norm_rms_eps(1e-6)
w.add_file_type(gguf.LlamaFileType.ALL_F32)

for key, f in r.fields.items():
    if not key.startswith('tokenizer.'):
        continue
    v = field_value(f)
    t = f.types[0]
    if t == gguf.GGUFValueType.ARRAY:
        w.add_array(key, v)
    elif t == gguf.GGUFValueType.STRING:
        w.add_string(key, v)
    elif t == gguf.GGUFValueType.UINT32:
        w.add_uint32(key, v)
    elif t == gguf.GGUFValueType.BOOL:
        w.add_bool(key, v)
    else:
        w.add_key_value(key, v, t)

rng = np.random.default_rng(0)
def t(name, *shape):
    w.add_tensor(name, (rng.standard_normal(shape) * 0.02).astype(np.float32))
head_dim = n_embd // n_head
t('token_embd.weight', n_vocab, n_embd)
w.add_tensor('output_norm.weight', np.ones(n_embd, dtype=np.float32))
for i in range(n_layer):
    p = f'blk.{i}.'
    w.add_tensor(p + 'attn_norm.weight', np.ones(n_embd, dtype=np.float32))
    t(p + 'attn_q.weight', n_embd, n_embd)
    t(p + 'attn_k.weight', n_head_kv * head_dim, n_embd)
    t(p + 'attn_v.weight', n_head_kv * head_dim, n_embd)
    w.add_tensor(p + 'attn_q.bias', np.zeros(n_embd, dtype=np.float32))
    w.add_tensor(p + 'attn_k.bias', np.zeros(n_head_kv * head_dim, dtype=np.float32))
    w.add_tensor(p + 'attn_v.bias', np.zeros(n_head_kv * head_dim, dtype=np.float32))
    t(p + 'attn_output.weight', n_embd, n_embd)
    w.add_tensor(p + 'ffn_norm.weight', np.ones(n_embd, dtype=np.float32))
    t(p + 'ffn_gate.weight', n_ff, n_embd)
    t(p + 'ffn_up.weight', n_ff, n_embd)
    t(p + 'ffn_down.weight', n_embd, n_ff)

w.write_header_to_file()
w.write_kv_data_to_file()
w.write_tensors_to_file()
w.close()
print('wrote', out_path, 'vocab', n_vocab)
