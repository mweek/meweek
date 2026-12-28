"""Голос: усе локально, текст нікуди не йде.

  voice.py samples            — зразки голосів з описів у config.json → voice/sample-*.wav (людина вибирає на слух)
  voice.py say 0/2 [коди] [N] — озвучити репліки вибраним голосом; 0/2 = перша половина, N = номер спроби
  voice.py check [0/2]        — розпізнати всі спроби, порівняти зі сценарієм, вибрати найкращі → voice/lines.json
"""
import os
import re
import sys
import time

import common as c
import numpy as np
import soundfile as sf

V = c.VID / 'voice'
SPEC = c.CFG.get('voice', {})
LANGUAGE = SPEC.get('language', 'Russian')


def model(name, threads):
    import torch
    from qwen_tts import Qwen3TTSModel
    torch.set_num_threads(threads)
    return torch, Qwen3TTSModel.from_pretrained(str(c.MODELS / name), device_map='cpu', dtype=torch.bfloat16, attn_implementation='sdpa')


def pitch(y, sr):
    """Типова висота голосу, Гц: чоловічий зазвичай 85–155, жіночий 165–255."""
    import librosa
    f0, r = librosa.yin(np.asarray(y), fmin=60, fmax=400, sr=sr), librosa.feature.rms(y=np.asarray(y))[0]
    n = min(len(f0), len(r))
    return float(np.median(f0[:n][r[:n] > r.max() * .2]))


def samples():
    torch, m = model('design', max(1, (os.cpu_count() or 2) - 1))
    V.mkdir(parents=True, exist_ok=True)
    for name, about in SPEC['descriptions'].items():
        torch.manual_seed(SPEC.get('seed', 7))
        t = time.time()
        w, sr = m.generate_voice_design(text=SPEC['sample_text'], language=LANGUAGE, instruct=about)
        sf.write(V / f'sample-{name}.wav', w[0], sr)
        print(name, round(len(w[0]) / sr, 1), 'с, тон', round(pitch(w[0], sr)), 'Гц, рахувалось', round(time.time() - t), 'с', flush=True)


def say(part, only, attempt):
    a, n = map(int, part.split('/'))
    torch, m = model('base', max(1, (os.cpu_count() or 2) // n))
    prompt = m.create_voice_clone_prompt(ref_audio=str(V / f"sample-{SPEC['use']}.wav"), ref_text=SPEC['sample_text'])
    jobs = [x for x in c.LINES if not only or x[0] in only][a::n]
    for k, text, _ in jobs:
        out = V / f'{k}.{attempt}.wav'
        if out.exists():
            continue
        clean = re.sub('[|«»]', '', SPEC.get('say', {}).get(k, text))  # say: інше написання лише для голосу (наголоси, латиниця)
        torch.manual_seed(attempt * 100 + len(clean))
        t = time.time()
        w, sr = m.generate_voice_clone(text=clean, language=LANGUAGE, voice_clone_prompt=prompt, max_new_tokens=400)
        sf.write(out, w[0], sr)
        print(k, round(len(w[0]) / sr, 1), 'с, рахувалось', round(time.time() - t), 'с', flush=True)


def listen(m, path):
    import librosa
    y, sr = sf.read(path, dtype='float32')
    y = y if y.ndim == 1 else y.mean(1)
    a, z = c.speech_bounds(y, sr)
    y = y[a:z]
    seg, _ = m.transcribe(librosa.resample(y, orig_sr=sr, target_sr=16000), language=c.LANG, beam_size=5, word_timestamps=True)
    seg = list(seg)
    return dict(text=' '.join(s.text.strip() for s in seg), dur=len(y) / sr, f0=pitch(y, sr),
                words=[[w.word.strip(), round(w.start, 2), round(w.end, 2)] for s in seg for w in s.words],
                lp=float(np.mean([s.avg_logprob for s in seg])) if seg else -9.)


def check(part):
    import difflib
    from faster_whisper import WhisperModel
    a, n = map(int, (part or '0/1').split('/'))
    m = WhisperModel(str(c.MODELS / 'whisper'), device='cpu', compute_type='int8', cpu_threads=max(1, (os.cpu_count() or 2) // n))
    heard = {}
    for f in V.glob('heard*.json'):
        heard.update(c.read_json(f))
    clean = lambda s: re.sub(r'\s+', ' ', re.sub(r'[\W_]', ' ', s.lower().replace('ё', 'е'))).strip()
    best = {}
    for k, text, _ in c.LINES[a::n]:
        for f in sorted(V.glob(f'{k}.*.wav')):
            if f.name not in heard:
                heard[f.name] = listen(m, f)
                c.write_json(V / f'heard{a}.json', heard)
            r = heard[f.name]
            same = difflib.SequenceMatcher(None, clean(text.replace('|', '')), clean(r['text'])).ratio()
            score = same + .05 * r['lp'] - .03 * max(0, len(text) / r['dur'] - 17.5)  # надто швидке — гірше
            if k not in best or score > best[k][0]:
                best[k] = (score, dict(file=f.name, same=round(same, 3), **r))
    if part and n > 1:
        return print('частину', part, 'розпізнано; наприкінці запусти voice.py check без частини')
    out = {k: v for k, (_, v) in best.items()}
    tone = float(np.median([v['f0'] for v in out.values()]))
    for k, v in out.items():
        if v['same'] < .97 or not .8 < v['f0'] / tone < 1.25:
            print('ПЕРЕВІР', k, v['same'], v['file'], 'тон', round(v['f0']), '| чути:', v['text'], '| треба:', c.TEXT[k])
    c.write_json(V / 'lines.json', out)
    total = sum(v['dur'] for v in out.values())
    print('реплік', len(out), 'з', len(c.LINES), '| мовлення', round(total), 'с | знаків за секунду',
          round(sum(len(c.TEXT[k]) for k in out) / total, 1), '| тон', round(tone), 'Гц | бракує:', [k for k, *_ in c.LINES if k not in out])


if __name__ == '__main__':
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == 'samples':
        samples()
    elif cmd == 'say':
        say(args[0] if args else '0/1', args[1].split(',') if len(args) > 1 and args[1] != '-' else None, int(args[2]) if len(args) > 2 else 1)
    elif cmd == 'check':
        check(args[0] if args else None)
    else:
        raise SystemExit(__doc__)
