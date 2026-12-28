"""Розклад і монтаж під голос.

  film.py plan          — розклад усього фільму → out/timeline.json, out/subs.srt, out/chapters.txt
  film.py s1 [stills]   — змонтувати сцену → out/s1.mp4 (або контрольні кадри → sheets/s1.png)
"""
import re
import subprocess
import sys

import cv2
import common as c
import numpy as np
from common import BAR, FPS, H_, OX, OY, SHT, SW, VH, VID, VW, W_, chunks, dur, key, marks, word

cv2.setNumThreads(1)
PLAN = c._load('plan')
SCENES, WINDOWS = PLAN.SCENES, PLAN.WINDOWS
IDS = list(SCENES)
BG, RING = c.bgr(c.COLORS['bg']), c.bgr(c.COLORS['ring'])
up = lambda t: int(np.ceil(t * FPS - 1e-6)) / FPS       # округлення вгору до кадру
smooth = lambda u: u * u * u * (u * (u * 6 - 15) + 10)


def camera(region):
    """Область сторінки (x0,y0,x1,y1) → камера (x, y, ширина) на сцені; низ кадру лишається субтитрам."""
    if region == 'W':
        return 0., 0., SW
    x0, y0, x1, y1 = region
    w = min(SW, max((x1 - x0) / .90, (y1 - y0) / .78 * 16 / 9, 820.))
    h = w * 9 / 16
    cx, cy = (x0 + x1) / 2 + OX, (y0 + y1) / 2 + OY + BAR
    return float(np.clip(cx - w / 2, 0, SW - w)), float(np.clip(cy - .44 * h, 0, SHT - h)), w


def split_events(sid):
    """Ділить події запису між репліками: `to` — номер останнього кадру репліки."""
    ev = [e for e in c.read_json(VID / 'rec' / sid / 'ev.json')['ev'] if e['t'] in ('place', 'img', 'hold', 'move', 'click')]
    groups, i = [], 0
    for step in SCENES[sid]:
        g = []
        if step.get('card') is None and step.get('to') is not None:
            while i < len(ev):
                g.append(ev[i])
                i += 1
                if ev[i - 1]['t'] == 'img' and ev[i - 1]['f'][:3] == step['to']:
                    while i < len(ev) and ev[i]['t'] == 'hold':
                        i += 1
                    break
        groups.append(g)
    rest = [e for e in ev[i:] if e['t'] != 'hold']
    if rest:
        raise SystemExit(f'{sid}: у плані не використано події запису, починаючи з {rest[0]}')
    return groups


def scene(sid):
    """Запис + план + голос → часова шкала сцени. Клік припадає на слово, позначене |."""
    R = dict(imgs=[], curs=[], clk=[], cams=[], hl=[], voice=[], caps=[], push=[], holes=[])
    t, pos, shown, window, last = .35, None, 0, None, None
    for s, g in zip(SCENES[sid], split_events(sid)):
        k, t0 = s['k'], t
        if s.get('card'):  # вставка-титр посеред сцени (наприклад, лічильник очікування)
            n = c.CARDS[s['card']]['len']
            R['holes'].append((t0, t0 + n, s['card']))
            t = t0 + n
            continue
        vd, mk = dur(k), marks(k)
        T0 = t0 + (.45 if any(e['t'] == 'place' for e in g) and shown else .1)
        R['voice'].append((T0, k))
        moves = [e for e in g if e['t'] == 'move']
        which = s.get('m') or [q + 1 if q < len(mk) else None for q in range(len(moves))]
        if len([x for x in which if x]) != len(mk):
            raise SystemExit(f'{k}: позначок | у тексті {len(mk)}, а рухів курсора {len(moves)}; задай m=[...] у плані')
        land, done, busy, q, mt = {}, {}, t0, 0, [T0 + x for x in mk]
        for e in g:
            if e['t'] == 'place':
                if WINDOWS[sid][min(shown, len(WINDOWS[sid]) - 1)] is not None:
                    if shown:
                        R['push'].append(busy)
                        pos = None
                        R['curs'].append((busy, busy, None, None))
                    window = WINDOWS[sid][min(shown, len(WINDOWS[sid]) - 1)]
                shown += 1
            elif e['t'] == 'img':
                f, a = e['f'][:3], busy
                if f in s.get('at', {}):
                    a = max(busy, mt[s['at'][f] - 1] - .75)
                R['imgs'].append((a, e['f'], e['fade'], window))
                busy = a + (.02 if e['fade'] else 0)
            elif e['t'] == 'hold':
                busy += min(e['s'], .055)
            elif e['t'] == 'move':
                p = (e['x'], e['y'])
                st = pos or (min(VW - 60, p[0] + 250), min(VH - 40, p[1] + 170))
                d = float(np.hypot(p[0] - st[0], p[1] - st[1]))
                n = min(.95, .34 + d / 1350) if d > 3 else .05
                m = which[q]
                arr = max(busy + n + .06, (mt[m - 1] + .12) if m else busy + n + .3)
                R['curs'].append((arr - n, arr, st, p))
                pos, busy, last = p, arr, m
                q += 1
                if m:
                    land[m] = done[m] = arr
            elif e['t'] == 'click':
                busy += .12
                R['clk'].append((busy, pos))
                busy += .10
                if last:
                    done[last] = busy
        if s.get('click'):  # клік, якого немає в записі (перехід за посиланням)
            R['clk'].append((busy + .15, pos))
            busy += .5

        def when(w, cam=False):
            if isinstance(w, float):
                return t0 + w
            if isinstance(w, int):
                return max(t0, land[w] - .75) if cam else land[w]
            if re.match(r'^\d+\+$', w):
                return done[int(w[:-1])] + .12
            return T0 + word(k, w) - (.3 if cam else .08)

        t = up(max(T0 + vd + .38, busy + .55))
        for w, r in s.get('cam', []):
            a = when(w, True)
            cut = a == t0 and (not R['cams'] or any(e['t'] == 'place' for e in g))
            R['cams'].append((a, 0. if cut else 1.05, camera(r)))
        lights = s.get('hl', [])
        for z in lights:
            a = when(z[0])
            ends = [(mt[z[2] - 1] - .45) if len(z) > 2 else t + .05]
            ends += [when(y[0]) - .05 for y in lights if when(y[0]) > a + .01]
            if s.get('hl_cut'):  # згасити підсвітку перед зміною картинки
                ends += [x[0] - .12 for x in R['imgs'] if x[0] > a + .3]
            R['hl'].append((a, min(ends), z[1]))
        for a, text in chunks(k):
            R['caps'].append((T0 + a, T0 + vd + .25, text))
    R['len'] = up(t + .45)
    R['cams'].sort(key=lambda x: x[0])
    for j in range(len(R['caps']) - 1):
        a, b, text = R['caps'][j]
        R['caps'][j] = (a, min(b, R['caps'][j + 1][0]), text)
    return R


def cards():
    """Титри: open і end з config.json, cN — назви розділів, решта — вставки в сцени."""
    out, voice = {}, {}
    for n in [x for x in ('open', 'end') if x in c.CARDS]:
        spec = c.CARDS[n]
        lines, gap = spec.get('lines', []), spec.get('gap', .5)
        t, starts = spec.get('lead', .5), []
        voice[n] = []
        for i, k in enumerate(lines):
            starts.append(t)
            voice[n].append((t, k))
            t += dur(k)
            if i < len(lines) - 1:
                t += gap[i] if isinstance(gap, list) else gap
        cues = {name: starts[lines.index(k)] + word(k, w) for name, (k, w) in spec.get('cues', {}).items()}
        out[n] = dict(starts=starts, cues=cues, len=up(t + spec.get('tail', 1.5 if lines else 3.)))
    for i, sid in enumerate(IDS, 1):
        k = f'{i}.c'
        voice[f'c{i}'] = [(.25, k)] if k in c.TEXT else []
        out[f'c{i}'] = dict(len=up(max(2.3, dur(k) + .75) if k in c.TEXT else 2.3))
    for n, spec in c.CARDS.items():
        if n not in ('open', 'end'):
            out[n], voice[n] = dict(len=spec['len']), []
    return out, voice


def timeline():
    C, V = cards()
    if len(c.CHAPTERS) != len(IDS):
        raise SystemExit(f'розділів у config.json {len(c.CHAPTERS)}, а сцен у plan.py {len(IDS)}')
    scenes = {s: scene(s) for s in IDS}
    order = ['open'] * ('open' in C) + [x for i, s in enumerate(IDS, 1) for x in (f'c{i}', s)] + ['end'] * ('end' in C)
    t, seq, voice, subs, chap, parts = 0., [], [], [], [], []
    for x in order:
        if x in C:
            if re.match(r'^c\d+$', x):
                chap.append((round(t, 2), c.CHAPTERS[int(x[1:]) - 1]))
            elif x == 'open':
                chap.append((0, c.CARDS[x].get('chapter', c.CFG.get('title', ''))))
            elif x == 'end':
                chap.append((t, c.CARDS[x].get('chapter', '')))
        n = C[x]['len'] if x in C else scenes[x]['len']
        seq.append((x, round(n * FPS)))
        parts.append(x)
        for j, h in enumerate([] if x in C else scenes[x]['holes']):
            parts += [h[2], f'{x}.{j + 1}']
        voice += [(t + a, k) for a, k in (V[x] if x in C else scenes[x]['voice'])]
        if x in C:
            own = []
            for a, k in V[x]:
                q = chunks(k)
                own += [(a + b, a + (q[j + 1][0] if j + 1 < len(q) else dur(k) + .2), text) for j, (b, text) in enumerate(q)]
            if x == 'open':  # лише на заставці напис малює сам титр; на решті титрів текст і так великий
                C[x]['subs'] = own
        else:
            own = scenes[x]['caps']
        subs += [(t + a, t + b, text) for a, b, text in own]
        t += n
    bars = {}
    for i, s in enumerate(IDS, 1):
        for im in scenes[s]['imgs']:
            kind, title = im[3]
            bars[key(f'bar|{title}|{s}')] = (kind, title, f'{i} / {len(IDS)} · {c.CHAPTERS[i - 1]}')
    c.write_json(VID / 'out' / 'timeline.json', dict(cards=C, bars=[(k, *v) for k, v in bars.items()], caps=[(key('cap|' + x), x) for x in sorted({x for *_, x in subs})],
                                                    seq=seq, parts=parts, voice=voice, subs=subs, chapters=chap, len=t))
    ts = lambda x: f'{int(x // 3600):02}:{int(x // 60) % 60:02}:{int(x) % 60:02},{int(x * 1000) % 1000:03}'
    u = sorted(subs)
    (VID / 'out' / 'subs.srt').write_text('\n'.join(f'{i + 1}\n{ts(a)} --> {ts(min(b, u[i + 1][0]) if i + 1 < len(u) else b)}\n{x}\n' for i, (a, b, x) in enumerate(u)), encoding='utf-8')
    meta = f";FFMETADATA1\ntitle={c.CFG.get('title', '')}\n"
    for i, (a, n) in enumerate(chap):
        meta += f'[CHAPTER]\nTIMEBASE=1/1000\nSTART={int(a * 1000)}\nEND={int((chap[i + 1][0] if i + 1 < len(chap) else t) * 1000)}\ntitle={n}\n'
    (VID / 'out' / 'chapters.txt').write_text(meta, encoding='utf-8')
    print('тривалість', f'{int(t // 60)}:{t % 60:04.1f}')
    for a, n in chap:
        print(f'  {int(a // 60)}:{int(a % 60):02} {n}')
    for s, r in scenes.items():
        gaps = [(x[1], round(y[0] - x[0] - dur(x[1]), 1)) for x, y in zip(r['voice'], r['voice'][1:]) if y[0] - x[0] - dur(x[1]) > 1.6]
        print(s, round(r['len'], 1), 'с', f'| довгі паузи після реплік: {gaps}' if gaps else '')


# ---------------------------------------------------------------- малювання
def rounded(m, x0, y0, x1, y1, r):
    p = lambda *v: tuple(int(round(q)) for q in v)
    r = max(1, int(r))
    cv2.rectangle(m, p(x0 + r, y0), p(x1 - r, y1), 255, -1)
    cv2.rectangle(m, p(x0, y0 + r), p(x1, y1 - r), 255, -1)
    for cx, cy in ((x0 + r, y0 + r), (x1 - r, y0 + r), (x0 + r, y1 - r), (x1 - r, y1 - r)):
        cv2.circle(m, p(cx, cy), r, 255, -1, cv2.LINE_AA)


def outline(o, x0, y0, x1, y1, r):
    pts = []
    for cx, cy, a in ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180)):
        pts += [(cx + r * np.cos(np.radians(g)), cy + r * np.sin(np.radians(g))) for g in np.linspace(a, a + 90, 14)]
    cv2.polylines(o, [np.round(np.array(pts) * 16).astype(np.int32)], True, RING, 7, cv2.LINE_AA, 4)


ARROW = np.array([[0, 0], [0, 17], [4, 13.4], [6.6, 19.4], [9.4, 18.2], [6.8, 12.4], [12, 12]], float) * 3.


def cursor(o, x, y, down, k):
    q = ARROW * k * (.9 if down else 1) + [x, y]
    fix = lambda a: np.round(a * 16).astype(np.int32)
    X0, Y0 = max(0, int(x) - 14), max(0, int(y) - 14)
    ov = o[Y0:max(0, int(y + 96 * k)), X0:max(0, int(x + 80 * k))]
    if ov.size:  # тінь
        m = np.zeros(ov.shape[:2], np.uint8)
        cv2.fillPoly(m, [fix(q - [X0, Y0] + [3, 6])], 255, cv2.LINE_AA, 4)
        m = cv2.GaussianBlur(m, (0, 0), 5)[..., None] / 255 * .38
        ov[:] = (ov * (1 - m)).astype(np.uint8)
    cv2.polylines(o, [fix(q)], True, (255, 255, 255), 8, cv2.LINE_AA, 4)
    cv2.fillPoly(o, [fix(q)], (27, 30, 27), cv2.LINE_AA, 4)


LEVELS = [3, 2.45, 2.0, 1.7, 1.44]  # зменшені копії сцени, щоб текст не мерехтів у русі


class Film:
    def __init__(self, sid):
        self.sid, self.R, self.cache, self.cap, self.base = sid, scene(sid), {}, {}, None

    def window(self):
        """Тло з тінню під вікном і маска округлених кутів (3 пікселі на одиницю)."""
        h3, w3, ww, hh, r = int(SHT * 3), int(round(SW * 3)), VW * 3, (BAR + VH) * 3, 36
        x, y = int(round(OX * 3)), int(OY * 3)
        b = np.empty((h3, w3, 3), np.uint8)
        b[:] = BG
        m = np.zeros((h3 // 6, w3 // 6), np.float32)
        cv2.rectangle(m, (x // 6, y // 6 + 7), ((x + ww) // 6, (y + hh) // 6 + 7), 1., -1)
        m = cv2.resize(cv2.GaussianBlur(m, (0, 0), 13), (w3, h3), interpolation=cv2.INTER_LINEAR)[..., None] * .34
        k = np.zeros((hh, ww), np.uint8)
        rounded(k, 0, 0, ww - 1, hh - 1, r)
        self.base, self.mask, self.o = (b * (1 - m)).astype(np.uint8), k, (x, y)

    def source(self, f, window, level):
        if (f, level) in self.cache:
            return self.cache[(f, level)]
        if len(self.cache) > 5:
            self.cache.pop(next(iter(self.cache)))
        a = self.cache.get((f, 3))
        if a is None:
            if self.base is None:
                self.window()
            im = cv2.imread(str(VID / 'rec' / self.sid / f))
            bar = cv2.imread(str(VID / 'ui' / (key(f'bar|{window[1]}|{self.sid}') + '.png')))[:, :, :3]
            win = np.vstack([bar[:BAR * 3], im])
            a, (x, y), r = self.base.copy(), self.o, 36
            q, z = a[y:y + win.shape[0], x:x + VW * 3], win.copy()
            for ys in (slice(0, r + 1), slice(-r - 1, None)):
                for xs in (slice(0, r + 1), slice(-r - 1, None)):
                    mm = self.mask[ys, xs][..., None] / 255.
                    z[ys, xs] = (win[ys, xs] * mm + q[ys, xs] * (1 - mm)).astype(np.uint8)
            q[:] = z
            if level != 3:
                self.cache[(f, 3)] = a
        if level != 3:
            a = cv2.resize(a, (int(round(a.shape[1] * level / 3)), int(round(a.shape[0] * level / 3))), interpolation=cv2.INTER_AREA)
        self.cache[(f, level)] = a
        return a

    def crop(self, i, cam):
        _, f, _, window = self.R['imgs'][i]
        z = W_ / cam[2]
        im = self.source(f, window, min([x for x in LEVELS if x >= z * .97] or [3]))
        kx, ky = im.shape[1] / SW, im.shape[0] / SHT
        M = np.array([[z / kx, 0, -cam[0] * z], [0, z / ky, -cam[1] * z]])
        return cv2.warpAffine(im, M, (W_, H_), flags=cv2.INTER_CUBIC if z / kx > .9 else cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    def cam(self, T):
        C = self.R['cams']
        p = C[0][2]
        for a, d, z in C[1:]:
            if T < a:
                break
            if d == 0:
                p = z
                continue
            u = smooth(min(1, (T - a) / d))
            w = p[2] * (z[2] / p[2]) ** u
            v = u if abs(z[2] - p[2]) < 1 else (w - p[2]) / (z[2] - p[2])
            p = (p[0] + (z[0] - p[0]) * v, p[1] + (z[1] - p[1]) * v, w)
        return p

    def view(self, T):
        R, p = self.R, self.cam(T)
        i = max([j for j, x in enumerate(R['imgs']) if x[0] <= T + 1e-6] or [0])
        a, _, fade, _ = R['imgs'][i]
        o, fade = self.crop(i, p), min(fade, .05)  # довша зміна кадрів дає «привидів» на тексті
        if fade > 0 and i > 0 and T - a < fade and not any(abs(x - a) < .03 for x in R['push']):
            u = (T - a) / fade
            o = cv2.addWeighted(o, u, self.crop(i - 1, p), 1 - u, 0)
        z = W_ / p[2]
        to = lambda q: ((q[0] + OX - p[0]) * z, (q[1] + OY + BAR - p[1]) * z)
        for a, b, r in R['hl']:
            u = min(1, (T - a) / .28) * min(1, (b - T) / .22) if a < T < b else 0
            if u > 0:
                u = smooth(u)
                g = (1 - u) * 14
                (x0, y0), (x1, y1) = to((r[0] - g, r[1] - g)), to((r[2] + g, r[3] + g))
                m = np.zeros((H_ // 2, W_ // 2), np.uint8)
                rounded(m, x0 / 2, y0 / 2, x1 / 2, y1 / 2, 8 * z / 2)
                m = cv2.resize(m, (W_, H_), interpolation=cv2.INTER_LINEAR)
                o = np.where(m[..., None] > 250, o, cv2.addWeighted(o, 1 - .22 * u, np.zeros_like(o), 0, 0))
                q = o.copy()
                outline(q, x0, y0, x1, y1, 8 * z)
                o = cv2.addWeighted(q, u, o, 1 - u, 0)
        for a, q in R['clk']:
            if 0 <= T - a < .5 and q:
                u = (T - a) / .5
                x, y = to(q)
                ring = o.copy()
                cv2.circle(ring, (int(x * 16), int(y * 16)), int((16 + 58 * smooth(u) ** .6) * 16), RING, 7, cv2.LINE_AA, 4)
                o = cv2.addWeighted(ring, 1 - u, o, u, 0)
        at = None
        for a, b, q, e in R['curs']:
            if T < a:
                break
            if e is None:
                at = None
                continue
            u = smooth(min(1, (T - a) / max(b - a, 1e-6)))
            d = np.array(e) - np.array(q)
            at = tuple(np.array(q) + d * u + np.array([-d[1], d[0]]) * .06 * np.sin(np.pi * u))
        if at:
            cursor(o, *to(at), any(0 <= T - a < .15 for a, _ in R['clk']), 1 + .35 * (z / 1.44 - 1))
        return o

    def frame(self, T):
        R = self.R
        if any(a <= T < b for a, b, _ in R['holes']):
            return None
        push = next((p for p in R['push'] if 0 <= T - p < .55), None)
        if push is not None and not any(abs(push - x[1]) < .05 for x in R['holes']):  # зсув між вікнами
            dx = int(round(W_ * smooth((T - push) / .55)))
            A, B = self.view(push - 1e-3), self.view(T)
            o = np.empty_like(B)
            o[:, :W_ - dx], o[:, W_ - dx:] = A[:, dx:], B[:, :dx]
        else:
            o = self.view(T)
        fade = [min(1, T / .35), 1 - min(1, max(0, (T - (R['len'] - .32)) / .3))]
        for a, b, _ in R['holes']:
            if a - .32 < T < a:
                fade.append((a - T) / .3)
            if b <= T < b + .35:
                fade.append((T - b) / .35)
        v = smooth(max(0, min(1, min(fade))))
        if v < 1:
            b = np.empty_like(o)
            b[:] = BG
            o = cv2.addWeighted(o, v, b, 1 - v, 0)
        now = [x for x in R['caps'] if x[0] <= T < x[1]]
        if now:
            a, b, text = now[-1]
            if text not in self.cap:
                self.cap[text] = cv2.imread(str(VID / 'ui' / (key('cap|' + text) + '.png')), cv2.IMREAD_UNCHANGED)
            im = self.cap[text]
            first, end = not any(abs(x[1] - a) < .02 for x in R['caps']), not any(abs(x[0] - b) < .02 for x in R['caps'])
            u = max(0, min(1, (T - a) / .12 if first else 1, (b - T) / .12 if end else 1))
            x, y = (W_ - im.shape[1]) // 2, 1362 - im.shape[0]
            z, m = o[y:y + im.shape[0], x:x + im.shape[1]], im[..., 3:] / 255. * u
            z[:] = (im[..., :3] * m + z * (1 - m)).round().astype(np.uint8)
        return o

    def moving(self, T):
        """Чи щось рухається в цю мить; нерухомі кадри не перемальовуємо."""
        R, d = self.R, 1.5 / FPS
        near = lambda a, b: a - d <= T <= b + d
        return (any(near(a, a + f) for a, _, f, _ in R['imgs']) or any(near(a, a + x) for a, x, _ in R['cams']) or any(near(a, b) for a, b, _, _ in R['curs'])
                or any(near(a, a + .5) for a, _ in R['clk']) or any(near(a, a + .3) or near(b - .25, b) for a, b, _ in R['hl'])
                or any(near(a, a + .13) or near(b - .13, b) for a, b, _ in R['caps']) or any(near(a, a + .56) for a in R['push'])
                or T < .4 or T > R['len'] - .4 or any(near(a - .35, a) or near(b, b + .4) for a, b, _ in R['holes']))


def encoder(path):
    return subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W_}x{H_}', '-r', str(FPS), '-i', '-',
                             '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '15', '-threads', '2',
                             '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', '120', '-video_track_timescale', '15360', str(path)], stdin=subprocess.PIPE)


def close(ff):
    ff.stdin.close()
    if ff.wait():
        raise SystemExit(f'ffmpeg завершився з кодом {ff.returncode}')


def stills(film):
    """Середина й кінець кожної репліки на одному аркуші."""
    tiles = []
    for t, k in [(t + dur(k) * q, k) for t, k in film.R['voice'] for q in (.45, .98)]:
        f = film.frame(t)
        f = cv2.resize(np.zeros((H_, W_, 3), np.uint8) if f is None else f, (960, 540), interpolation=cv2.INTER_AREA)
        cv2.putText(f, f'{k} {t:.1f}', (8, 22), 0, .6, (0, 0, 255), 2)
        tiles.append(f)
    while len(tiles) % 4:
        tiles.append(np.zeros_like(tiles[0]))
    (VID / 'sheets').mkdir(exist_ok=True)
    cv2.imwrite(str(VID / 'sheets' / f'{film.sid}.png'), np.vstack([np.hstack(tiles[r:r + 4]) for r in range(0, len(tiles), 4)]))
    print(film.sid, round(film.R['len'], 1), 'с → sheets/' + film.sid + '.png')


def render(film):
    n_all, out, part, buf, drawn = round(film.R['len'] * FPS), VID / 'out', 0, None, 0
    holes = [(round(a * FPS), round(b * FPS)) for a, b, _ in film.R['holes']]
    ff = encoder(out / f'{film.sid}.mp4')
    for n in range(n_all):
        if any(a <= n < b for a, b in holes):
            if any(n == a for a, _ in holes):
                close(ff)
                part, buf = part + 1, None
                ff = encoder(out / f'{film.sid}.{part}.mp4')
            continue
        T = n / FPS + 1e-7
        if buf is None or film.moving(T):
            buf = film.frame(T).tobytes()
            drawn += 1
        ff.stdin.write(buf)
    close(ff)
    print(film.sid, 'готово', round(film.R['len'], 1), 'с; кадрів', n_all, 'намальовано', drawn, flush=True)


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    if sys.argv[1] == 'plan':
        timeline()
    elif len(sys.argv) > 2:
        stills(Film(sys.argv[1]))
    else:
        render(Film(sys.argv[1]))
