"""3D mouse report tests (spacemouse.py; GitHub issue 24), runnable without a device or a desktop GUI:
python -m unittest discover -s tests -p test_spacemouse.py.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import spacemouse  # noqa: E402


def i16s(*vals):
    return b''.join(int(v).to_bytes(2, 'little', signed=True) for v in vals)


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.st = {'t': [0, 0, 0], 'r': [0, 0, 0], 'buttons': 0, 'seq': 0, 'at': 0}

    def test_translation_rotation_buttons(self):
        st = self.st
        self.assertTrue(spacemouse.parse_report(bytes([1]) + i16s(100, -50, 7), st))
        self.assertTrue(spacemouse.parse_report(bytes([2]) + i16s(-300, 0, 20), st))
        self.assertTrue(spacemouse.parse_report(bytes([3, 2, 0, 0, 0]), st))
        self.assertEqual((st['t'], st['r'], st['buttons'], st['seq']), ([100, -50, 7], [-300, 0, 20], 2, 3))

    def test_six_axes_in_one_report(self):
        # (some devices send the six axes together in report 1)
        spacemouse.parse_report(bytes([1]) + i16s(1, 2, 3, 4, 5, 6), self.st)
        self.assertEqual((self.st['t'], self.st['r']), ([1, 2, 3], [4, 5, 6]))

    def test_others_left_alone(self):
        self.assertFalse(spacemouse.parse_report(bytes([7, 1, 2]), self.st))
        self.assertFalse(spacemouse.parse_report(b'', self.st))
        self.assertEqual(self.st['seq'], 0)


if __name__ == '__main__':
    unittest.main()
