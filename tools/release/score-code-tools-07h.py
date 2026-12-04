"""07h execution scoring bridge for one final answer (stdin). No model is called; nothing is sent anywhere.

Reuses, read-only and hash-pinned, the 07h-claude-v1 runtime: answer_format.extract_final_text and
run.validate_answer (format/strict JSON, declarations only), then scoring.stage_build/preflight/load_scorer/score_answer
(-> scorer/score.py run -> sandbox/run_repro.py): seeded mode against the 16 selected defects and 24 decoys on the
verified bytecode trees, 3 runs, majority, early stop, 20 s, in the pinned image with --network none, --read-only,
--cap-drop ALL, no-new-privileges, UID 65534, 1 CPU, 512 MB, 128 PIDs, /tmp 64 MB. Each run is its own uniquely named
--rm container that run_repro removes itself. Nothing is written under the 07h tree: the staged build, repro cache and
answer file live in the private --work directory given by the caller.

Usage: python3 -I -S -B score-code-tools-07h.py --work DIR [--verdicts DIR --trial ID] [--jobs N] < final.txt
Prints one JSON object (no answer or repro text)."""
import sys
sys.dont_write_bytecode = True
import argparse
import ast
import hashlib
import importlib.util
import json
import re
from pathlib import Path

RUNTIME = Path('/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111/code-python-07h-claude-v1/runtime')
PINS = {
    'scoring.py': 'bd64c0d6b5b87921f101f538e9677692624754e488d03299c20f9dd355d0b2c9',
    'answer_format.py': '38ecd38d851a9248f421e6078b358e8501dcb08913e8ce809ac3cdb46e38acd5',
    'run.py': 'cfbb55fb68de058874fa7134e3cd117ecdfd7bfec569040192141b232e0c61e8',
    'plan.json': '6607caf9529ef3d4152ef39342def5ec4db8b7ac7d4b02b32cb0f2854f6b7185',
    'custody.py': 'e7ed2c7a4e676ae9534c1887705c289f69c78711c6dd873e0b1f7816e65f9211',
    'host_receipts.py': '2d44d418289eb612768626f3169dfd52aa38b9bb4570e8b9bb93f39138921d83',
    'scorer/score.py': 'cdc128cc6e558f823d98bef02e95b39480a98e200e42508375febaad6b0a1e93',
    'scorer/sandbox/run_repro.py': '6a0c0b1d8d566ab2164678df3336c69ac74edb7417998710f30defee63311977',
    'scorer/sandbox/lint_repro.py': 'a126b59b2c24a38cf63fb55744d837671451a6a9c01a41de9377a620bfa65d88',
    'scorer/sandbox/runner.py': 'c6219eb3f3c04e0c83bb763052a3d85e68ebaf65a28afe6b0c6bf87672bf3ec4',
}
IMAGE_ID = 'sha256:81c0aac584c3e136c75a8da272f5d08e45e1f2ae00701fbce768f490dd22164b'
MAX = 512 * 1024


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pinned():
    if RUNTIME.resolve(strict=True) != RUNTIME:
        raise ValueError('runtime path alias')
    for rel, digest in PINS.items():
        p = RUNTIME / rel
        if p.is_symlink() or not p.is_file() or sha(p.read_bytes()) != digest:
            raise ValueError('pinned 07h scoring source drift: ' + rel)


def declarations(path, bindings, functions, classes=()):
    """Exact pinned declarations only (run.py has runner side effects; it is never imported)."""
    tree = ast.parse(path.read_bytes(), filename=path.name)
    chosen = {}
    for node in tree.body:
        name = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and node.targets[0].id in bindings:
            name = node.targets[0].id
        elif isinstance(node, ast.FunctionDef) and node.name in functions or isinstance(node, ast.ClassDef) and node.name in classes:
            name = node.name
        if name:
            if name in chosen:
                raise ValueError('duplicate declaration')
            chosen[name] = node
    if set(chosen) != set(bindings + functions + classes):
        raise ValueError('missing declaration')
    namespace = {'json': json, 're': re}
    exec(compile(ast.Module(body=list(chosen.values()), type_ignores=[]), path.name, 'exec'), namespace)
    return namespace


def load_scoring():
    spec = importlib.util.spec_from_file_location('c07h_runtime_scoring', RUNTIME / 'scoring.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--work', required=True)
    parser.add_argument('--verdicts')
    parser.add_argument('--trial')
    parser.add_argument('--jobs', type=int)
    parser.add_argument('--result-out')  # review export: the full scorer result (per-finding rows), create-only
    args = parser.parse_args()
    raw_bytes = sys.stdin.buffer.read(MAX + 1)
    if len(raw_bytes) > MAX:
        raise ValueError('answer too large')
    raw = raw_bytes.decode('utf-8', errors='strict')
    pinned()
    extract = declarations(RUNTIME / 'answer_format.py', ('POLICY', '_MARKER', '_JSON_OPEN', '_BARE'), ('extract_final_text',))['extract_final_text']
    validate = declarations(RUNTIME / 'run.py', ('FINDING_KEYS', 'FILE_PATTERN', 'STRINGS'), ('strict_loads', 'validate_answer'), ('Invalid',))['validate_answer']
    payload, info = extract(raw)
    strict_raw = validate(raw)
    checked = validate(payload) if info['wrapperError'] is None else {'valid': False, 'reason': info['wrapperError'], 'findings': None}
    out = {'schema': 'goal-code-tools-07h-score-v1', 'finalSha256': sha(raw_bytes), 'presentation': info['presentation'],
           'wrapperError': info['wrapperError'], 'strictRawValid': strict_raw['valid'], 'valid': checked['valid'],
           'invalidReason': None if checked['valid'] else checked['reason'], 'findings': checked['findings'],
           'payloadSha256': sha(payload.encode('utf-8')) if checked['valid'] else None, 'status': 'answer-invalid', 'metrics': None}
    if not checked['valid']:
        print(json.dumps(out, sort_keys=True))
        return
    work = Path(args.work)
    if not work.is_absolute() or work.resolve(strict=True) != work or not work.is_dir() or any(work.iterdir()):
        raise ValueError('work must be an empty canonical directory')
    if work.is_relative_to(RUNTIME.parent):
        raise ValueError('work inside the 07h tree')
    scoring = load_scoring()
    plan = scoring.load(RUNTIME / 'plan.json')
    if plan['scoring']['imageId'] != IMAGE_ID:
        raise ValueError('scoring image differs')
    flight = scoring.preflight(plan)  # sealed inputs, every bytecode tree in place, pinned image id via the docker CLI
    verdicts = {}
    if args.verdicts:
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', args.trial or ''):
            raise ValueError('trial id required with verdicts')
        for kind in scoring.VERDICT_KINDS:
            source = Path(args.verdicts) / kind / (args.trial + '.json')
            if source.is_file() and not source.is_symlink():
                json.loads(source.read_bytes())
                verdicts[kind] = source
    build_dir = scoring.stage_build(plan, work / 'build')
    module = scoring.load_scorer()
    result = scoring.score_answer(module, build_dir, payload, work, plan, verdicts, None, args.jobs)
    if args.result_out:
        target = Path(args.result_out)
        if not target.is_absolute() or target.exists() or target.resolve().is_relative_to(RUNTIME.parent):
            raise ValueError('result-out must be a new absolute path outside the 07h tree')
        target.write_text(json.dumps(result, sort_keys=True, indent=1) + '\n')
    metrics = scoring.subset(result['metrics'])
    out.update(status='scored', metrics=metrics, credited=sorted(result.get('credited') or {}),
               judgeCredited=sorted(result.get('judge_credited') or {}), dockerRuns=result.get('docker_runs_this_invocation'),
               pending=scoring.pending_reasons(result, verdicts), verdictInputs=sorted(verdicts), answerSha256=result.get('answer_sha256'),
               scorer={'sha256': plan['scoring']['scorer'], 'treeForm': plan['scoring']['treeForm'], 'runs': plan['scoring']['runs'],
                       'earlyStop': plan['scoring']['earlyStop'], 'timeoutSeconds': plan['scoring']['timeoutSeconds'],
                       'treesVerified': flight['treesVerified'], 'imageId': flight['imageId'], 'mode': 'seeded'},
               resultSha256=sha(json.dumps(result, sort_keys=True).encode('utf-8')))
    print(json.dumps(out, sort_keys=True))


try:
    main()
except Exception as exc:  # no answer text in errors
    print(json.dumps({'schema': 'goal-code-tools-07h-score-v1', 'status': 'scoring-infra',
                      'error': type(exc).__name__ + ': ' + str(exc)[:200]}), file=sys.stdout)
    sys.exit(2)
