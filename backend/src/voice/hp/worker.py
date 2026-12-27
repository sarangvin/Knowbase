"""Records notes on the HP laptop while the owner's Mac is not available.

The site decides what there is to do (../work.ts): the HP is only given notes
the Mac has left waiting. In the same order: a quick version first (LuxTTS,
about 2.5 times as long as the audio), then a better one (Qwen 1.7B, about 40
times as long). It has a key for four routes of the site, and no other way in.

    worker.py                  keep going, started by install.ps1 at boot
    worker.py render <dir>     one recording; a process of its own, so it can be
                               stopped at once and frees its memory

Next to this file: key.txt, ref.wav and ref.txt (the owner's voice and what it
says), ref_short.* (its first six seconds), models/, venv/.
Everything about a note is deleted once it has been sent.
"""
import ctypes, difflib, json, os, re, shutil, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path

HOME = Path(__file__).resolve().parent
SITE = os.environ.get("VOICE_SITE", "https://rabbitholelearn.app")
JOBS = HOME / "tmp"
POLL, RENEW = 20, 600
# How long the Mac gets to take a new note first; and again after the longest
# it can hold one it fell asleep on.
MAC_FIRST = (65, 190)
GOOD, USABLE, BREATH = 0.9, 0.75, 0.45  # as in ../worker.ts
TRIES = {"fast": 2, "good": 2}
THREADS = 4


# --- One recording -----------------------------------------------------------

def fast_voice():
    import torch, zipvoice.modeling_utils as mu
    from zipvoice.onnx_modeling import OnnxModel
    root = str(HOME / "models" / "luxtts")
    ref = (HOME / "ref_short.txt").read_text(encoding="utf8").strip()
    # It would look for its model online, and transcribe a sample we know.
    mu.snapshot_download = lambda *a, **k: root
    mu.pipeline = lambda *a, **k: (lambda wav: {"text": ref})
    from zipvoice.luxvoice import LuxTTS
    tts = LuxTTS(device="cpu", threads=THREADS)
    tts.model = OnnxModel(root + "/text_encoder_int8.onnx", root + "/fm_decoder_int8.onnx", num_thread=THREADS)
    prompt = tts.encode_prompt(str(HOME / "ref_short.wav"), duration=8, rms=0.1)

    def say(text, seed):
        torch.manual_seed(seed)
        # Slower than it would go by itself, to match the owner's pace.
        return tts.generate_speech(text, prompt, num_steps=4, t_shift=0.9, speed=0.72).numpy().squeeze(), 48000
    return say


def good_voice():
    import torch
    from qwen_tts import Qwen3TTSModel
    # float32: this processor has to imitate the smaller formats, slowly.
    tts = Qwen3TTSModel.from_pretrained(str(HOME / "models" / "qwen-1.7B"), device_map="cpu", dtype=torch.float32)
    prompt = tts.create_voice_clone_prompt(ref_audio=str(HOME / "ref.wav"), ref_text=(HOME / "ref.txt").read_text(encoding="utf8").strip())

    def say(text, seed):
        torch.manual_seed(seed)
        # 12.5 steps make a second of speech; twice what the text needs, so a
        # take that never ends is cut off.
        wavs, rate = tts.generate_voice_clone(text=text, language="English", voice_clone_prompt=prompt, max_new_tokens=60 + int(len(text) / 20 * 12.5 * 2))
        return wavs[0], rate
    return say


words = lambda s: re.sub(r"[^a-z0-9]+", " ", re.sub(r"['’]", "", s.lower())).split()


def scores(takes):
    """How closely each take matches its text, as ../check.py does on the Mac."""
    import librosa
    from transformers import pipeline
    listen = pipeline("automatic-speech-recognition", model=str(HOME / "models" / "whisper-base"), device="cpu", chunk_length_s=30)
    out = []
    for wav, text in takes:
        heard = listen(librosa.load(wav, sr=16000)[0], generate_kwargs={"language": "en"})["text"]
        out.append(round(difflib.SequenceMatcher(None, words(text), words(heard), autojunk=False).ratio(), 3))
    return out


def render(d: Path):
    """Reads job.json, leaves out.m4a and result.json. Paragraphs already in
    the folder are from before it was stopped, and are kept."""
    import gc, soundfile, torch
    torch.set_num_threads(THREADS)
    job = json.loads((d / "job.json").read_text(encoding="utf8"))
    take = job["take"]
    best = [{"text": t, "wav": None, "score": -1} for t in job["script"].split("\n\n")]
    for n in range(TRIES[take]):
        redo = [i for i, b in enumerate(best) if b["score"] < GOOD]
        if not redo:
            break
        say = None
        for i in redo:
            wav = d / f"{i}-{n}.wav"
            if not wav.exists():
                say = say or (fast_voice() if take == "fast" else good_voice())
                audio, rate = say(best[i]["text"], 42 + n)
                soundfile.write(str(d / "part.wav"), audio, rate)
                (d / "part.wav").replace(wav)
        say = None
        gc.collect()
        for i, s in zip(redo, scores([(str(d / f"{i}-{n}.wav"), best[i]["text"]) for i in redo])):
            if s > best[i]["score"]:
                best[i].update(score=s, wav=d / f"{i}-{n}.wav")
    result = {"scores": [b["score"] for b in best]}
    bad = next((b for b in best if b["score"] < USABLE), None)
    if bad:
        # Starts with "misread", see ../work.ts.
        result["error"] = f"misread ({bad['score']}): {bad['text'][:80]}"
    else:
        pads = [f"[{i}]aresample=48000,apad=pad_dur={BREATH}[p{i}]" for i in range(len(best))]
        graph = ";".join(pads) + ";" + "".join(f"[p{i}]" for i in range(len(best))) + f"concat=n={len(best)}:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11[out]"
        out = d / "out.m4a"
        subprocess.run(["ffmpeg", "-v", "error", "-y", *[x for b in best for x in ("-i", str(b["wav"]))], "-filter_complex", graph, "-map", "[out]",
                        "-ac", "1", "-ar", "48000", "-c:a", "aac", "-b:a", "56k", "-movflags", "+faststart", str(out)], check=True)
        result["seconds"] = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)], check=True, capture_output=True, text=True).stdout)
    (d / "result.json").write_text(json.dumps(result), encoding="utf8")


# --- Keeping going -----------------------------------------------------------

def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def call(path, body=None, kind="application/json"):
    req = urllib.request.Request(SITE + "/api/voice" + path, data=body, method="GET" if path == "/queue" else "POST", headers={
        "Authorization": "Bearer " + (HOME / "key.txt").read_text().strip(), "Content-Type": kind, "User-Agent": "rabbithole-voice-hp"})
    with urllib.request.urlopen(req, timeout=90) as r:
        text = r.read()
        return json.loads(text) if text else None


def claim(only_first=False):
    return call("/work/claim" + ("?only=first" if only_first else ""), b"{}")


def on_battery():
    import psutil
    b = psutil.sensors_battery()
    return b is not None and not b.power_plugged


def keep_awake(on):
    if os.name == "nt":
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | (1 if on else 0))


class Queue:
    """Notices new notes from the site's cached answer, which costs nothing."""
    mark = None
    checks: list = []

    def news(self):
        """True when it is time to ask for a first version."""
        mark = call("/queue")["mark"]
        now = time.time()
        if mark and mark != self.mark:
            self.checks = self.checks + [now + s for s in MAC_FIRST]
        self.mark = mark
        due = [t for t in self.checks if t <= now]
        self.checks = [t for t in self.checks if t > now]
        return bool(due)

    def nap(self):
        """Until the next look at the site, or the next check if sooner."""
        return max(1, min([POLL] + [t - time.time() for t in self.checks]))


def start(d):
    flags = subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 0
    return subprocess.Popen([sys.executable, __file__, "render", str(d)], stdout=open(d / "out.log", "a"), stderr=subprocess.STDOUT, creationflags=flags)


def stop(child):
    # On Windows a venv's python only starts the real one, so stop both.
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(child.pid)], capture_output=True)
    else:
        child.kill()
    child.wait()


def do(job, queue):
    """Records one note and sends it."""
    log("recording" if job["first"] else "better version of", job["path"], f"({job['take']})")
    began, claim_q = time.time(), "?claim=" + job["claim"]
    d = JOBS / job["claim"]
    d.mkdir(parents=True)
    (d / "job.json").write_text(json.dumps(job), encoding="utf8")
    child, renewed, polled, sent_after = start(d), began, began, 0
    try:
        while True:
            time.sleep(2)
            now = time.time()
            try:
                if now - renewed > RENEW:
                    renewed = now
                    if not call("/work/renew" + claim_q, b"{}")["held"]:
                        log("  no longer ours")
                        return
                if not job["first"] and now - polled > POLL:
                    polled = now
                    urgent = claim(True)["job"] if queue.news() else None
                    if urgent:
                        if child:
                            stop(child)
                        do(urgent, queue)
                        child = None if (d / "result.json").exists() else start(d)
                        renewed = 0  # it may have been a while
            except OSError as e:  # includes every urllib error
                log("  not reachable:", e)
            if child and child.poll() is None:
                continue
            if not (d / "result.json").exists():
                raise RuntimeError("stopped early: " + (d / "out.log").read_text(errors="replace").strip()[-300:])
            child = None
            result = json.loads((d / "result.json").read_text())
            if "error" in result:
                raise RuntimeError(result["error"])
            if now < sent_after:
                continue
            try:
                q = f"{claim_q}&take={job['take']}&seconds={result['seconds']}"
                answer = call("/work/finish" + q, (d / "out.m4a").read_bytes(), "audio/mp4")["result"]
            except urllib.error.HTTPError:
                raise
            except OSError as e:
                log("  not sent yet:", e)
                sent_after = now + 60
                continue
            if answer == "playing":
                log("  somebody is listening, replacing it later")
                sent_after = now + 60
                continue
            log(f"  {answer}: {result['seconds']:.0f}s of audio, took {now - began:.0f}s, matches {result['scores']}")
            return
    except Exception as e:
        log("  failed:", e)
        try:
            call("/work/fail" + claim_q, json.dumps({"error": str(e)}).encode())
        except OSError:
            pass  # the claim runs out by itself
    finally:
        if child and child.poll() is None:
            stop(child)
        shutil.rmtree(d, ignore_errors=True)


def main():
    shutil.rmtree(JOBS, ignore_errors=True)
    queue, due = Queue(), 0.0
    log("watching", SITE)
    while True:
        try:
            if queue.news() or time.time() >= due:
                keep_awake(True)
                while True:
                    # A better version takes most of an hour, too much for a battery.
                    got = claim(only_first=on_battery())
                    if not got["job"]:
                        break
                    do(got["job"], queue)
                due = time.time() + got["again"] if got["again"] else float("inf")
                keep_awake(False)
        except Exception as e:
            log("not reachable:", e)
            keep_awake(False)
            time.sleep(60)
        time.sleep(queue.nap())


if __name__ == "__main__":
    if sys.argv[1:2] == ["render"]:
        render(Path(sys.argv[2]))
    else:
        main()
