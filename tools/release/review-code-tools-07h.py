"""Read one bounded answer on stdin; emit only schema/extraction facts, never run repros."""
import ast
import hashlib
import json
from pathlib import Path
import re
import stat
import sys

ROOT = Path('/Users/toby/pi/pi-workflow-analyze/reports/analysis/hard-tasks-20261111')
MAX = 512 * 1024
SOURCES = {
    'code-python-07h-claude-v1/answer_format.py': '38ecd38d851a9248f421e6078b358e8501dcb08913e8ce809ac3cdb46e38acd5',
    'code-python-07h-claude-v1/run.py': 'cfbb55fb68de058874fa7134e3cd117ecdfd7bfec569040192141b232e0c61e8',
    'code-python-07h/ANSWER-SCHEMA.json': '92222f8e270e2866cb829179cf773a4d2bcc2e898885327de945ed70ccd7b180',
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pinned_sources():
    data = {}
    for rel, expected in SOURCES.items():
        p = ROOT / rel
        s = p.lstat()
        if not stat.S_ISREG(s.st_mode) or p.resolve(strict=True) != p or s.st_size > MAX:
            raise ValueError('source path')
        with p.open('rb') as f:
            raw = f.read(MAX + 1)
        if sha(raw) != expected:
            raise ValueError('source digest')
        data[rel] = raw
    return list(data.values())


def load_declarations(source, file, bindings, functions, classes=()):
    # The exact source bytes were independently pinned above. Do not import either legacy module:
    # run.py has unrelated runner dependencies and registration side effects. Only its schema definitions load.
    tree = ast.parse(source, filename=file)
    chosen = {}
    for node in tree.body:
        name = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id in bindings:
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
    # No answer bytes enter parse/compile/exec; they are only passed to the pinned data validators below.
    exec(compile(ast.Module(body=list(chosen.values()), type_ignores=[]), file, 'exec'), namespace)
    return namespace


def inspect(raw, schema_sha):
    formatter, runner, schema = pinned_sources()
    if sha(schema) != schema_sha:
        raise ValueError('answer schema drift')
    extract = load_declarations(formatter, 'answer_format.py', ('POLICY', '_MARKER', '_JSON_OPEN', '_BARE'),
                                ('extract_final_text',))['extract_final_text']
    validator = load_declarations(runner, 'run.py', ('FINDING_KEYS', 'FILE_PATTERN', 'STRINGS'),
                                  ('strict_loads', 'validate_answer'), ('Invalid',))['validate_answer']
    payload, info = extract(raw)
    strict_raw = validator(raw)['valid']
    checked = validator(payload) if info['wrapperError'] is None else {'valid': False, 'findings': None}
    return {'schema': 'goal-code-tools-07h-format-review-v1', 'status': 'review-only', 'finalSha256': sha(raw.encode('utf-8')),
            'strictRaw': strict_raw, 'valid': checked['valid'], 'findings': checked['findings'], 'executions': 0,
            'payloadSha256': sha(payload.encode('utf-8')) if checked['valid'] else None}


try:
    raw = sys.stdin.buffer.read(MAX + 1)
    if len(raw) > MAX or len(sys.argv) != 2:
        raise ValueError('input boundary')
    print(json.dumps(inspect(raw.decode('utf-8', errors='strict'), sys.argv[1]), separators=(',', ':')))
except Exception:
    print('07h review refused', file=sys.stderr)
    sys.exit(1)
