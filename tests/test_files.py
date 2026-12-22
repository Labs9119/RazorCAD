"""Where Used and Collect Files on disk (razorcad.py), runnable without a desktop GUI:
python -m unittest discover -s tests -p test_files.py.

Only the methods tested are loaded from the desktop entry point (as test_plugins.py does), so pywebview isn't.
"""
import ast
import base64
import json
import os
from pathlib import Path
import tempfile
import time
import types
import unittest

NAMES = {'names_in', 'save_into', 'where_used'}


def api():
    source = ast.parse((Path(__file__).resolve().parents[1] / 'razorcad.py').read_text(encoding='utf-8'))
    body = [n for c in source.body if isinstance(c, ast.ClassDef) for n in c.body if isinstance(n, ast.FunctionDef) and n.name in NAMES]
    assert {n.name for n in body} == NAMES

    def write_atomic(path, data, binary=False):
        Path(path).write_bytes(data if binary else data.encode('utf-8'))
    ns = dict(os=os, json=json, time=time, base64=base64, write_atomic=write_atomic)
    exec(compile(ast.Module(body=body, type_ignores=[]), 'razorcad.py', 'exec'), ns)
    return type('Api', (), {n: ns[n] for n in NAMES})()


class FilesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = os.path.join(os.path.realpath(tmp.name), 'jobs')

    def write(self, rel, doc=None):
        path = os.path.join(self.dir, *rel.split('/'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        Path(path).write_text(json.dumps(doc or {}), encoding='utf-8')
        return path

    def test_where_used_looks_in_the_folders_round_the_part(self):
        part = self.write('J1/parts/Frame.rcad')
        other = self.write('J1/parts/Other.rcad')
        self.write('J1/parts/Asm.rasm', {'parts': [{'doc': {'parts': [{'path': part.replace('\\', '/')}]}}]})
        self.write('J1/parts/a/b/c/Deep.rdrw', {'models': [{'path': part}]})
        self.write('J1/drawings/rev A/Frame.rdrw', {'models': [{'path': part}]})
        self.write('J1/drawings/Other.rdrw', {'models': [{'path': other}]})
        self.write('J1/Job.rasm', {'parts': [{'path': part}]})
        self.write('J1/Broken.rasm')
        self.write('J2/drawings/Not this job.rdrw', {'models': [{'path': part}]})
        self.assertEqual(sorted(x['name'] for x in api().where_used(part)), ['Asm.rasm', 'Deep.rdrw', 'Frame.rdrw', 'Job.rasm'])

    def test_names_already_in_the_picked_folder(self):
        self.write('pack/A.rcad')
        self.write('Secret.rcad')
        folder, a = os.path.join(self.dir, 'pack'), api()
        self.assertEqual(a.names_in(folder, ['A.rcad']), [])  # (not picked by the user)
        a._picked_folder = folder
        self.assertEqual(a.names_in(folder, ['A.rcad', 'B.rcad', '../Secret.rcad', '', None]), ['A.rcad'])
        self.assertEqual(a.names_in(self.dir, ['Secret.rcad']), [])
        self.assertTrue(a.save_into(folder, 'B.rcad', base64.b64encode(b'x').decode()))
        self.assertEqual(a.names_in(folder, ['B.rcad']), ['B.rcad'])


if __name__ == '__main__':
    unittest.main()
