import importlib.util
import sys
import unittest
from pathlib import Path
from types import ModuleType


class FakeInput(ModuleType):
    def __init__(self, name):
        super().__init__(name)
        self.calls = []
        self.PAUSE = None
        self.FAILSAFE = False
        self.pointer_position = (100, 100)

    def keyDown(self, key):
        self.calls.append(("keyDown", key))

    def keyUp(self, key):
        self.calls.append(("keyUp", key))

    def mouseDown(self, button):
        self.calls.append(("mouseDown", button))

    def mouseUp(self, button):
        self.calls.append(("mouseUp", button))

    def moveRel(self, dx, dy, relative=False):
        if self.FAILSAFE and self.pointer_position == (0, 0):
            raise RuntimeError("fail-safe triggered at screen corner")
        self.calls.append(("moveRel", dx, dy, relative))
        self.pointer_position = (
            self.pointer_position[0] + dx,
            self.pointer_position[1] + dy
        )


class FakePyAutoGUI(ModuleType):
    def __init__(self):
        super().__init__("pyautogui")
        self.calls = []
        self.PAUSE = None
        self.FAILSAFE = True

    def scroll(self, amount):
        self.calls.append(("scroll", amount))


fake_input = FakeInput("pydirectinput")
fake_pyautogui = FakePyAutoGUI()
sys.modules["pydirectinput"] = fake_input
sys.modules["pyautogui"] = fake_pyautogui

module_path = Path(__file__).resolve().parents[1] / "c4-input.py"
spec = importlib.util.spec_from_file_location("c4_input", module_path)
c4_input = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c4_input)


class InputSafetyTests(unittest.TestCase):
    def setUp(self):
        fake_input.calls.clear()
        fake_pyautogui.calls.clear()
        c4_input.pressed_mods.clear()
        c4_input.pressed_keys.clear()
        c4_input.pressed_buttons.clear()
        c4_input.mouse_acc["dx"] = 0
        c4_input.mouse_acc["dy"] = 0
        c4_input.wheel_acc["delta"] = 0

    def test_wheel_handling_disables_pauses_and_preserves_interleaved_input(self):
        self.assertEqual(fake_input.PAUSE, 0)
        self.assertEqual(fake_pyautogui.PAUSE, 0)
        self.assertFalse(fake_pyautogui.FAILSAFE)

        c4_input.handle({
            "kind": "keydown", "key": "a", "code": "KeyA",
            "ctrl": False, "alt": False, "shift": False, "meta": False
        })
        c4_input.handle({"kind": "wheel", "delta": 120, "deltaMode": 0})
        c4_input.handle({"kind": "mousedown", "button": 0})

        self.assertIn(("keyDown", "a"), fake_input.calls)
        self.assertIn(("mouseDown", "left"), fake_input.calls)
        self.assertIn(("scroll", -3), fake_pyautogui.calls)

    def test_wheel_delta_modes_are_normalized(self):
        self.assertEqual(c4_input.wheel_delta_to_clicks(120, 0), -3)
        self.assertEqual(c4_input.wheel_delta_to_clicks(2, 1), -2)
        self.assertEqual(c4_input.wheel_delta_to_clicks(1, 2), -3)

    def test_small_wheel_events_accumulate_instead_of_being_dropped(self):
        c4_input.handle({"kind": "wheel", "delta": 40, "deltaMode": 0})
        c4_input.handle({"kind": "wheel", "delta": 40, "deltaMode": 0})
        c4_input.handle({"kind": "wheel", "delta": 40, "deltaMode": 0})

        self.assertEqual(fake_pyautogui.calls, [("scroll", -1), ("scroll", -1), ("scroll", -1)])

    def test_session_end_releases_pressed_keys_and_buttons(self):
        c4_input.handle({
            "kind": "keydown", "key": "a", "code": "KeyA",
            "ctrl": False, "alt": False, "shift": False, "meta": False
        })
        c4_input.handle({"kind": "mousedown", "button": 0})
        c4_input.handle({"kind": "session-end"})

        self.assertIn(("keyUp", "a"), fake_input.calls)
        self.assertIn(("mouseUp", "left"), fake_input.calls)
        self.assertFalse(c4_input.pressed_keys)
        self.assertFalse(c4_input.pressed_buttons)

    def test_corner_recovery_and_invalid_pointer_values(self):
        self.assertFalse(fake_input.FAILSAFE)
        c4_input.handle({"kind": "mousedown", "button": 99})
        c4_input.handle({
            "kind": "mousemove", "relative": True,
            "dx": float("inf"), "dy": 0
        })
        self.assertEqual(fake_input.calls, [])

        fake_input.pointer_position = (0, 0)
        c4_input.handle({
            "kind": "mousemove", "relative": True, "dx": 4, "dy": 1
        })

        self.assertEqual(fake_input.calls, [("moveRel", 4, 1, True)])

    def test_mouse_moves_use_relative_injection(self):
        c4_input.handle({
            "kind": "mousemove", "relative": True, "dx": 4, "dy": -3
        })

        self.assertEqual(fake_input.calls, [("moveRel", 4, -3, True)])

    def test_fractional_mouse_moves_accumulate_until_a_pixel_is_available(self):
        for _ in range(3):
            c4_input.handle({
                "kind": "mousemove", "relative": True, "dx": 0.25, "dy": 0
            })

        self.assertEqual(fake_input.calls, [])
        c4_input.handle({
            "kind": "mousemove", "relative": True, "dx": 0.25, "dy": 0
        })

        self.assertEqual(fake_input.calls, [("moveRel", 1, 0, True)])

    def test_input_events_are_not_written_to_a_log(self):
        log_path = module_path.parent / "c4-latest.log"
        before = log_path.stat() if log_path.exists() else None
        c4_input.handle({
            "kind": "keydown", "key": "x", "code": "KeyX",
            "ctrl": False, "alt": False, "shift": False, "meta": False
        })
        after = log_path.stat() if log_path.exists() else None
        self.assertEqual(
            None if before is None else (before.st_size, before.st_mtime_ns),
            None if after is None else (after.st_size, after.st_mtime_ns)
        )


if __name__ == "__main__":
    unittest.main()
