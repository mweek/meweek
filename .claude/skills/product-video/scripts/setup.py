"""Разова підготовка: віртуальне середовище Python і моделі у VID_TOOLS (типово ~/.cache/product-video).

  python3 setup.py [--no-design]   потрібно ≈16 ГБ диска; повторний запуск докачує лише те, чого бракує
Ще потрібні: ffmpeg, node і playwright (npm i playwright && npx playwright install chromium).
"""
import os
import shutil
import subprocess
import sys
import venv
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TOOLS = Path(os.environ.get('VID_TOOLS', Path.home() / '.cache' / 'product-video')).resolve()
PACKAGES = ['qwen-tts==0.1.1', 'faster-whisper==1.2.1', 'librosa', 'soundfile', 'soxr', 'opencv-python-headless', 'numpy']
QWEN = ['config.json', 'generation_config.json', 'merges.txt', 'vocab.json', 'tokenizer_config.json', 'preprocessor_config.json', 'model.safetensors',
        'speech_tokenizer/config.json', 'speech_tokenizer/configuration.json', 'speech_tokenizer/preprocessor_config.json', 'speech_tokenizer/model.safetensors']
MODELS = {
    'base': ('Qwen/Qwen3-TTS-12Hz-1.7B-Base', QWEN),            # озвучує репліки за зразком голосу
    'design': ('Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign', QWEN),   # створює зразки голосів за описом
    'whisper': ('Systran/faster-whisper-medium', ['config.json', 'model.bin', 'tokenizer.json', 'vocabulary.txt']),
}


def fetch(job):
    repo, name, folder = job
    out = TOOLS / 'models' / folder / name
    if out.exists() and out.stat().st_size:
        return f'{folder}/{name}: є', True
    out.parent.mkdir(parents=True, exist_ok=True)
    part = out.with_name(out.name + '.part')
    # напряму файлом: через API легко впертися в ліміт запитів (429)
    r = subprocess.run(['curl', '-sfL', '--retry', '6', '--retry-delay', '8', '--retry-all-errors', '-o', str(part), f'https://huggingface.co/{repo}/resolve/main/{name}'])
    if r.returncode or not part.exists():
        return f'{folder}/{name}: ПОМИЛКА curl {r.returncode}', False
    part.replace(out)
    return f'{folder}/{name}: {out.stat().st_size // 1_000_000} МБ', True


if __name__ == '__main__':
    skip = {'design'} if '--no-design' in sys.argv else set()
    for tool in ('ffmpeg', 'node', 'curl'):
        print(tool, 'є' if shutil.which(tool) else 'НЕМАЄ — встанови')
    env = TOOLS / 'venv'
    py = env / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not py.exists():
        venv.create(env, with_pip=True)
    subprocess.run([str(py), '-m', 'pip', 'install', '-q', *PACKAGES], check=True)
    with ThreadPoolExecutor(4) as pool:
        done = list(pool.map(fetch, [(repo, f, d) for d, (repo, files) in MODELS.items() if d not in skip for f in files]))
    for text, ok in done:
        if not ok or 'МБ' in text:
            print(text)
    print('Python для решти скриптів:', py)
    sys.exit(0 if all(ok for _, ok in done) else 1)
