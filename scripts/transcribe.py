#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Local audio fallback for video courses without accessible captions."""
import argparse, json, os, sys, time
from pathlib import Path

def log(msg):
    print(msg, file=sys.stderr, flush=True)

def write_json_atomic(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
    os.replace(tmp, path)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--output', required=True)
    ap.add_argument('--model', default='small')
    ap.add_argument('--device', default='auto')
    ap.add_argument('--language', default='zh')
    ap.add_argument('--cuda-dir', default='')
    ap.add_argument('--max-seconds', type=float, default=0)
    args = ap.parse_args()
    if args.cuda_dir:
        for sub in ('cublas/bin', 'cudnn/bin', 'cuda_nvrtc/bin'):
            d = os.path.join(args.cuda_dir, 'nvidia', *sub.split('/'))
            if os.path.isdir(d):
                os.add_dll_directory(d)
                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')
    # faster-whisper 1.2.1 passes a PyAV option removed in the installed PyAV 19.
    # The option only controls metadata warnings for our own downloaded audio, so omit it.
    import av
    _av_open = av.open
    def _av_open_compat(*args, **kwargs):
        kwargs.pop('metadata_errors', None)
        return _av_open(*args, **kwargs)
    av.open = _av_open_compat
    from faster_whisper import WhisperModel
    # The cached CUDA stack on this machine lacks cuBLAS and can hang during fallback;
    # default to deterministic CPU int8. A user may explicitly request cuda if it is available.
    if args.device == 'auto':
        candidates = [('cuda', 'float16'), ('cpu', 'int8')] if args.cuda_dir else [('cpu', 'int8')]
    elif args.device == 'cpu':
        candidates = [('cpu', 'int8')]
    else:
        candidates = [(args.device, 'float16' if args.device == 'cuda' else 'int8')]
    last = None
    for device, compute_type in candidates:
        for vad in (True, False):
            started = time.time()
            try:
                log(f'trying device={device} compute={compute_type} vad={vad} model={args.model}')
                model = WhisperModel(args.model, device=device, compute_type=compute_type)
                segments, info = model.transcribe(args.input, language=args.language, beam_size=5,
                                                  vad_filter=vad, condition_on_previous_text=False)
                out = []
                last_log = started
                for seg in segments:
                    text = (seg.text or '').strip()
                    if text:
                        out.append({'from': round(float(seg.start), 2), 'to': round(float(seg.end), 2), 'text': text})
                    if args.max_seconds and float(seg.end) >= args.max_seconds:
                        break
                    if time.time() - last_log > 20:
                        log(f'transcribed {len(out)} segments, audio time {getattr(seg, "end", 0):.0f}s')
                        last_log = time.time()
                if not out:
                    raise RuntimeError('transcriber returned no speech')
                data = {'engine': 'faster-whisper', 'model': args.model, 'device': device,
                        'language': getattr(info, 'language', args.language), 'duration': float(getattr(info, 'duration', 0) or 0),
                        'segments': out, 'text': ' '.join(x['text'] for x in out)}
                write_json_atomic(args.output, data)
                log(f'done: {len(out)} segments in {time.time() - started:.1f}s')
                return 0
            except Exception as e:
                last = e
                log(f'failed device={device} compute={compute_type} vad={vad}: {type(e).__name__}: {str(e)[:300]}')
    log('all transcription attempts failed: ' + str(last))
    return 1

if __name__ == '__main__':
    raise SystemExit(main())
