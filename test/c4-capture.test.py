import importlib.util
import os
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


module_path = Path(__file__).resolve().parents[1] / "c4-capture.py"
spec = importlib.util.spec_from_file_location("c4_capture", module_path)
c4_capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c4_capture)


class CaptureTests(unittest.TestCase):
    def test_selects_dxgi_output_by_physical_monitor_bounds(self):
        outputs = [[
            SimpleNamespace(
                desc=SimpleNamespace(
                    DesktopCoordinates=SimpleNamespace(left=0, top=0, right=1920, bottom=1080)
                ),
                update_desc=lambda: None
            ),
            SimpleNamespace(
                desc=SimpleNamespace(
                    DesktopCoordinates=SimpleNamespace(left=1920, top=0, right=3840, bottom=1080)
                ),
                update_desc=lambda: None
            )
        ]]

        self.assertEqual(c4_capture.find_output(outputs, (1920, 0, 3840, 1080)), (0, 1))

    def test_rejects_unknown_monitor_bounds(self):
        with self.assertRaisesRegex(RuntimeError, "could not be matched"):
            c4_capture.find_output([], (0, 0, 1920, 1080))

    def test_accepts_native_monitor_refresh_rates(self):
        self.assertEqual(c4_capture.normalize_frame_rate("120"), 120)
        self.assertEqual(c4_capture.normalize_frame_rate("75"), 75)

    def test_selects_windows_capture_with_cursor_exclusion_enabled(self):
        created = {}
        camera = SimpleNamespace(
            _duplicator=SimpleNamespace(
                _session=SimpleNamespace(is_cursor_capture_enabled=False)
            )
        )

        class FakeDxcam:
            @staticmethod
            def create(**kwargs):
                created.update(kwargs)
                return camera

        with patch.dict(os.environ, {"DXCAM_WINRT_CURSOR_CAPTURE": "1"}):
            self.assertIs(c4_capture.create_cursor_free_camera(FakeDxcam, 0, 1), camera)
            self.assertEqual(os.environ["DXCAM_WINRT_CURSOR_CAPTURE"], "0")
            self.assertEqual(created["backend"], "winrt")

    def test_fails_closed_if_windows_capture_keeps_cursor_enabled(self):
        class FakeDxcam:
            @staticmethod
            def create(**kwargs):
                return SimpleNamespace(
                    _duplicator=SimpleNamespace(
                        _session=SimpleNamespace(is_cursor_capture_enabled=True)
                    )
                )

        with patch.dict(os.environ, {"DXCAM_WINRT_CURSOR_CAPTURE": "0"}):
            with self.assertRaisesRegex(RuntimeError, "confirm cursor exclusion"):
                c4_capture.create_cursor_free_camera(FakeDxcam, 0, 0)

    def test_normalizes_visible_cursor_to_selected_monitor(self):
        bounds = (1920, 0, 3840, 1080)
        position = c4_capture.normalize_cursor_position((2880, 540), bounds)

        self.assertEqual(position, {"visible": True, "x": 0.5, "y": 0.5})

    def test_hides_cursor_when_windows_hides_it_or_it_is_outside_monitor(self):
        bounds = (1920, 0, 3840, 1080)

        self.assertEqual(
            c4_capture.normalize_cursor_position((2000, 100), bounds, visible=False),
            {"visible": False}
        )
        self.assertEqual(
            c4_capture.normalize_cursor_position((3840, 100), bounds),
            {"visible": False}
        )

    def test_reads_windows_cursor_visibility_and_position(self):
        def get_cursor_info(cursor_info_pointer):
            cursor_info = cursor_info_pointer._obj
            cursor_info.flags = c4_capture.CURSOR_SHOWING
            cursor_info.ptScreenPos.x = 250
            cursor_info.ptScreenPos.y = 125
            return True

        self.assertEqual(
            c4_capture.read_cursor_position(get_cursor_info, (100, 25, 300, 225)),
            {"visible": True, "x": 0.75, "y": 0.5}
        )

    def test_rejects_unsupported_or_boolean_frame_rates(self):
        for value in (True, "0", "121", "not-a-rate"):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    c4_capture.normalize_frame_rate(value)

    def test_frame_header_has_little_endian_dimensions_and_payload_size(self):
        import io
        import struct

        class FakeStdout:
            def __init__(self):
                self.buffer = io.BytesIO()

            def write(self, data):
                return self.buffer.write(data)

            def flush(self):
                self.buffer.flush()

        stdout = FakeStdout()
        c4_capture.write_frame(stdout, 1280, 720, b"jpeg")
        self.assertEqual(stdout.buffer.getvalue()[:12], struct.pack("<III", 1280, 720, 4))
        self.assertEqual(stdout.buffer.getvalue()[12:], b"jpeg")


if __name__ == "__main__":
    unittest.main()
