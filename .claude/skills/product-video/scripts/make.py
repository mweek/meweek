"""Збирання фільму. Запускати Python з VID_TOOLS/venv, папка фільму — у VID.

  make.py segments s1,s2   аркуш кадрів запису з сіткою координат — щоб писати plan.py
  make.py plan             розклад під голос + субтитри й шапки вікон
  make.py stills [s1,s2]   контрольні кадри всіх сцен (дивитися до рендеру!)
  make.py render [імена]   рендер титрів і сцен, паралельно
  make.py sound            голос за розкладом, гучність −16 LUFS
  make.py join             → out/film-1440.mp4 (розділи, субтитри) і out/film-1080.mp4
  make.py check            кадри, декодування, гучність, звірка мови з субтитрами, оглядові аркуші
"""
import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import common as c
import numpy as np
from common import FPS, VID

HERE, OUT, SHEETS = Path(__file__).parent, VID / 'out', VID / 'sheets'
RATE = 48000


def run(*cmd):
    r = subprocess.run([str(x) for x in cmd], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"ПОМИЛКА: {' '.join(map(str, cmd))[:160]}\n{r.stdout[-800:]}{r.stderr[-1500:]}")
    return (r.stdout + r.stderr).strip()


def parallel(jobs):
    with ThreadPoolExecutor(min(4, os.cpu_count() or 2)) as pool:
        for text in pool.map(lambda j: run(*j), jobs):
            print(text, flush=True)


def film(*a):
    return (sys.executable, HERE / 'film.py', *a)


def card(*a):
    return ('node', HERE / 'cards.js', *a)


def timeline():
    t = c.read_json(OUT / 'timeline.json')
    return t or sys.exit('спершу make.py plan')


def segments(ids):
    import cv2
    tiles = []
    for sid in ids:
        seg, img = 0, None

        def flush():
            if img is None:
                return
            im = cv2.resize(cv2.imread(str(VID / 'rec' / sid / img)), (960, 468), interpolation=cv2.INTER_AREA)
            for x in range(200, c.VW, 200):
                cv2.line(im, (int(x * .6), 0), (int(x * .6), 468), (200, 160, 255), 1)
                cv2.putText(im, str(x), (int(x * .6) + 2, 10), 0, .35, (0, 0, 255), 1)
            for y in range(100, c.VH, 100):
                cv2.line(im, (0, int(y * .6)), (960, int(y * .6)), (200, 160, 255), 1)
                cv2.putText(im, str(y), (2, int(y * .6) - 2), 0, .35, (0, 0, 255), 1)
            cv2.putText(im, f'{sid} {img[:3]}', (850, 460), 0, .6, (0, 0, 255), 2)
            tiles.append(im)
        for e in c.read_json(VID / 'rec' / sid / 'ev.json')['ev']:
            if e['t'] == 'note':
                flush()
                seg, img = seg + 1, None
                print(f"\n{sid} · {seg}: {e['text']}")
            elif e['t'] == 'img':
                img = e['f']
                print(' ', e['f'][:3], end='')
            elif e['t'] in ('move', 'rect'):
                x, y, w, h = e['b']
                print(f"  {e['t']} ({x},{y},{x + w},{y + h})", end='')
            elif e['t'] in ('click', 'place'):
                print('  ' + e['t'], end='')
        flush()
        print()
    while len(tiles) % 3:
        tiles.append(np.zeros_like(tiles[0]))
    SHEETS.mkdir(exist_ok=True)
    cv2.imwrite(str(SHEETS / 'segments.png'), np.vstack([np.hstack(tiles[i:i + 3]) for i in range(0, len(tiles), 3)]))


def sound():
    import librosa
    import soundfile as sf
    T = timeline()
    n_all = int(sum(n for _, n in T['seq']) / FPS * RATE)
    o, end = np.zeros(n_all, np.float32), 0
    for t, k in T['voice']:
        y, sr = sf.read(VID / 'voice' / c.VOICE[k]['file'], dtype='float32')
        y = y if y.ndim == 1 else y.mean(1)
        a0, z = c.speech_bounds(y, sr)
        lead = min(a0, int(.11 * sr))  # лишаємо вдих і тиху першу приголосну
        y = y[a0 - lead:min(len(y), z + int(.10 * sr))].copy()
        n = int(.03 * sr)
        y[:n] *= np.linspace(0, 1, n)
        y[-n:] *= np.linspace(1, 0, n)
        y = librosa.resample(y, orig_sr=sr, target_sr=RATE, res_type='soxr_hq')
        on = np.abs(y) > .02
        y *= min(2.5, max(.4, .13 / float(np.sqrt((y[on] ** 2).mean()))))
        a = max(0, int((t - lead / sr) * RATE))
        if a < end - int(.05 * RATE):
            raise SystemExit(f'репліка {k} накладається на попередню')
        piece = y[:max(0, n_all - a)]
        o[a:a + len(piece)] += piece
        end = a + len(y)
    sf.write(OUT / 'raw.wav', o, RATE, subtype='PCM_24')
    soft = 'highpass=f=70,acompressor=threshold=-22dB:ratio=2.2:attack=12:release=160:makeup=1.5'
    p = run('ffmpeg', '-hide_banner', '-i', OUT / 'raw.wav', '-af', soft + ',loudnorm=I=-16:TP=-1.5:LRA=7:print_format=json', '-f', 'null', '-')
    j = json.loads(p[p.rindex('{'):p.rindex('}') + 1])
    exact = f"measured_I={j['input_i']}:measured_TP={j['input_tp']}:measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}"
    run('ffmpeg', '-y', '-loglevel', 'error', '-i', OUT / 'raw.wav', '-af', f'{soft},loudnorm=I=-16:TP=-1.5:LRA=7:linear=true:{exact}', '-ar', RATE, '-c:a', 'pcm_s24le', OUT / 'voice.wav')
    print('звук', round(n_all / RATE, 2), 'с')


LANG3 = {'ru': 'rus', 'uk': 'ukr', 'en': 'eng', 'pl': 'pol', 'de': 'deu', 'fr': 'fra', 'es': 'spa', 'it': 'ita', 'pt': 'por'}


def join():
    T, lang = timeline(), LANG3.get(c.LANG, 'und')
    (OUT / 'list.txt').write_text(''.join(f"file '{x}.mp4'\n" for x in T['parts']), encoding='utf-8')
    run('ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', OUT / 'list.txt', '-c', 'copy', OUT / 'picture.mp4')
    run('ffmpeg', '-y', '-loglevel', 'error', '-i', OUT / 'picture.mp4', '-i', OUT / 'voice.wav', '-i', OUT / 'subs.srt', '-i', OUT / 'chapters.txt',
        '-map', '0:v', '-map', '1:a', '-map', '2:s', '-map_metadata', '3', '-map_chapters', '3', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-c:s', 'mov_text',
        '-metadata:s:a:0', f'language={lang}', '-metadata:s:s:0', f'language={lang}', '-disposition:s:0', '0', '-movflags', '+faststart', OUT / 'film-1440.mp4')
    run('ffmpeg', '-y', '-loglevel', 'error', '-i', OUT / 'film-1440.mp4', '-map', '0:v', '-map', '0:a', '-map_chapters', '-1', '-vf', 'fps=30,scale=1920:1080:flags=lanczos',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', OUT / 'film-1080.mp4')
    for f in ('film-1440.mp4', 'film-1080.mp4'):
        print(f, round((OUT / f).stat().st_size / 1e6, 1), 'МБ')


def listen(a, z):
    """Розпізнає шматок готового фільму й порівнює слова та час із субтитрами."""
    import difflib
    from faster_whisper import WhisperModel
    pcm = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(a), '-t', str(z - a), '-i', str(OUT / 'film-1440.mp4'), '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    m = WhisperModel(str(c.MODELS / 'whisper'), device='cpu', compute_type='int8', cpu_threads=2)
    seg, _ = m.transcribe(np.frombuffer(pcm, np.float32), language=c.LANG, beam_size=3, word_timestamps=True)
    W = [(c.norm(x.word), x.start + a) for s in seg for x in s.words if c.norm(x.word)]
    B = [(c.norm(w), t, i == 0) for t, _, text in sorted(timeline()['subs']) if a <= t < z - 2 for i, w in enumerate(text.split()) if c.norm(w)]
    M = difflib.SequenceMatcher(None, [x[0] for x in B], [x[0] for x in W], autojunk=False)
    same = M.get_matching_blocks()
    shift = [W[k.b + i][1] - B[k.a + i][1] for k in same for i in range(k.size) if B[k.a + i][2]]
    diff = [(' '.join(x[0] for x in B[i:j]), ' '.join(x[0] for x in W[k:l])) for o, i, j, k, l in M.get_opcodes() if o != 'equal']
    print(f'{a:.0f}–{z:.0f} с: збіг слів {sum(k.size for k in same) / max(1, len(B)):.0%}, зсув мови від субтитру: типовий {np.median(shift or [0]):+.2f} с, найбільший {max(map(abs, shift or [0])):.2f} с | різне:', diff)


def check():
    import cv2
    T, f = timeline(), OUT / 'film-1440.mp4'
    want = sum(n for _, n in T['seq'])
    got = int(run('ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', f).split(',')[0])
    print('кадрів', got, 'за планом', want, 'ЗБІГ' if got == want else 'НЕ ЗБІГАЄТЬСЯ')
    p = run('ffmpeg', '-hide_banner', '-i', f, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-')
    print('гучність:', ' '.join(x.strip() for x in p[p.rindex('Summary:'):].splitlines() if x.strip().startswith(('I:', 'Peak:', 'LRA:'))))
    print('декодування:', run('ffmpeg', '-v', 'error', '-i', f, '-map', '0:v', '-map', '0:a', '-f', 'null', '-') or 'без помилок')
    cap, tiles, step = cv2.VideoCapture(str(f)), [], max(2., T['len'] / 56)
    for t in np.arange(step / 2, T['len'], step):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * FPS))
        ok, im = cap.read()
        if ok:
            im = cv2.resize(im, (960, 540), interpolation=cv2.INTER_AREA)
            cv2.putText(im, f'{int(t // 60)}:{t % 60:04.1f}', (8, 20), 0, .55, (0, 0, 255), 2)
            tiles.append(im)
    SHEETS.mkdir(exist_ok=True)
    for q in range(0, len(tiles), 28):
        page = tiles[q:q + 28]
        page += [np.zeros_like(page[0])] * (-len(page) % 4)
        cv2.imwrite(str(SHEETS / f'film-{q // 28 + 1}.png'), np.vstack([np.hstack(page[i:i + 4]) for i in range(0, len(page), 4)]))
    print('оглядові аркуші: sheets/film-*.png — передивитися всі')
    cuts = np.arange(0, T['len'], 64.)
    parallel([(sys.executable, HERE / 'make.py', 'listen', a, min(a + 66, T['len'])) for a in cuts if T['len'] - a > 3])


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    names = sys.argv[2].split(',') if len(sys.argv) > 2 else None
    if cmd == 'segments':
        segments(names)
    elif cmd == 'plan':
        print(run(*film('plan')))
        print(run(*card('parts')))
    elif cmd == 'stills':
        parallel([film(s, 'stills') for s in names or list(c._load('plan').SCENES)])
    elif cmd == 'render':
        T = timeline()
        names = names or [x for x, _ in sorted(T['seq'], key=lambda x: -x[1])] + [x for x in T['parts'] if x in T['cards'] and x not in dict(map(tuple, T['seq']))]
        parallel([card('card', x) if x in T['cards'] else film(x) for x in names])
    elif cmd == 'sound':
        sound()
    elif cmd == 'join':
        join()
    elif cmd == 'check':
        check()
    elif cmd == 'listen':
        listen(float(sys.argv[2]), float(sys.argv[3]))
    else:
        raise SystemExit(__doc__)
