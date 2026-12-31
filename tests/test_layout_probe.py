"""Protocol tests, no NSH process or external engine required."""
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from layout_probe import snapshots, validate_size


class Probe(unittest.TestCase):
    options = dict(width=640, height=780, selectors={'label': 'title'})

    def record(self, theme, role='label'):
        data = dict(colorScheme=theme, width=640, height=780,
                    nodes=[dict(id=role, x=10.5, y=1, width=4, height=9)])
        return ' info js @@layout ' + json.dumps(data) + '\n'

    def test_protocol(self):
        light = self.record('light')
        dark = self.record('dark')
        frames = snapshots('noise\n' + light + dark, self.options)
        self.assertEqual(frames['light']['nodes'][0]['x'], 10.5)
        for log in (light, light + dark + dark, light + self.record('dark', 'other')):
            with self.assertRaises(ValueError):
                snapshots(log, self.options)

    def test_native_window_must_follow_requested_size(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'size.png'
            for scale in (1, 2):
                path.write_bytes(bytes(16) + struct.pack('>II', 640 * scale, 780 * scale))
                validate_size(path, self.options)
            path.write_bytes(bytes(16) + struct.pack('>II', 2000, 1560))
            with self.assertRaisesRegex(ValueError, '2000x1560'):
                validate_size(path, self.options)


if __name__ == '__main__':
    unittest.main()
