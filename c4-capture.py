#!/usr/bin/env python3
import argparse
import ctypes
import io
import json
import os
import struct
import sys
import threading
import time


MAX_FRAME_BYTES = 64 * 1024 * 1024
CURSOR_SHOWING = 0x00000001
CURSOR_POLL_INTERVAL = 1.0 / 30


class CursorPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


class CursorInfo(ctypes.Structure):
    _fields_ = [
        ("cbSize", ctypes.c_uint),
        ("flags", ctypes.c_uint),
        ("hCursor", ctypes.c_void_p),
        ("ptScreenPos", CursorPoint)
    ]


def parse_bounds(args):
    values = (args.x, args.y, args.width, args.height)
    if any(isinstance(value, bool) or not isinstance(value, int) for value in values):
        raise ValueError("Monitor bounds must be integers.")
    if args.width <= 0 or args.height <= 0:
        raise ValueError("Monitor bounds must have positive dimensions.")
    return args.x, args.y, args.x + args.width, args.y + args.height


def find_output(outputs, bounds):
    for device_index, device_outputs in enumerate(outputs):
        for output_index, output in enumerate(device_outputs):
            output.update_desc()
            coordinates = output.desc.DesktopCoordinates
            actual = (
                coordinates.left,
                coordinates.top,
                coordinates.right,
                coordinates.bottom
            )
            if actual == bounds:
                return device_index, output_index
    raise RuntimeError("The selected display could not be matched to a DXGI output.")


def normalize_frame_rate(value):
    if isinstance(value, bool):
        raise ValueError("Frame rate must be a supported numeric rate.")
    try:
        frame_rate = int(value)
    except (TypeError, ValueError) as error:
        raise ValueError("Frame rate must be a supported numeric rate.") from error
    if frame_rate < 1 or frame_rate > 120:
        raise ValueError("The requested frame rate is not supported.")
    return frame_rate


def apply_commands(stdin, state, stop_event):
    for line in stdin:
        try:
            message = json.loads(line)
            if not isinstance(message, dict) or message.get("type") != "frame-rate":
                continue
            state["frame_rate"] = normalize_frame_rate(message.get("value"))
        except (json.JSONDecodeError, ValueError) as error:
            print(f"Invalid native capture command: {error}", file=sys.stderr, flush=True)
    stop_event.set()


def encode_jpeg(frame, image_module):
    height, width = frame.shape[:2]
    image = image_module.fromarray(frame)
    output = io.BytesIO()
    image.save(output, format="JPEG", quality=90, optimize=False)
    payload = output.getvalue()
    if len(payload) > MAX_FRAME_BYTES:
        raise RuntimeError("Captured frame exceeded the native capture frame limit.")
    return width, height, payload


def create_cursor_free_camera(dxcam_module, device_index, output_index):
    os.environ["DXCAM_WINRT_CURSOR_CAPTURE"] = "0"
    camera = dxcam_module.create(
        device_idx=device_index,
        output_idx=output_index,
        output_color="RGB",
        backend="winrt",
        processor_backend="numpy"
    )
    session = camera._duplicator._session
    if session is None or session.is_cursor_capture_enabled is not False:
        raise RuntimeError("Windows capture did not confirm cursor exclusion.")
    return camera


def create_cursor_info_reader(user32):
    get_cursor_info = user32.GetCursorInfo
    get_cursor_info.argtypes = [ctypes.POINTER(CursorInfo)]
    get_cursor_info.restype = ctypes.c_int
    return get_cursor_info


def normalize_cursor_position(point, bounds, visible=True):
    if not visible or point is None or bounds is None:
        return {"visible": False}
    x = point[0] - bounds[0]
    y = point[1] - bounds[1]
    width = bounds[2] - bounds[0]
    height = bounds[3] - bounds[1]
    if width <= 0 or height <= 0 or x < 0 or y < 0 or x >= width or y >= height:
        return {"visible": False}
    return {"visible": True, "x": x / width, "y": y / height}


def read_cursor_position(get_cursor_info, bounds):
    cursor_info = CursorInfo()
    cursor_info.cbSize = ctypes.sizeof(CursorInfo)
    if not get_cursor_info(ctypes.byref(cursor_info)):
        raise ctypes.WinError(ctypes.get_last_error())
    position = (cursor_info.ptScreenPos.x, cursor_info.ptScreenPos.y)
    return normalize_cursor_position(
        position,
        bounds,
        visible=bool(cursor_info.flags & CURSOR_SHOWING)
    )


def write_cursor_position(stderr, position):
    stderr.write("C4_CURSOR " + json.dumps(position, separators=(",", ":")) + "\n")
    stderr.flush()


def write_frame(stdout, width, height, payload):
    stdout.write(struct.pack("<III", width, height, len(payload)))
    stdout.write(payload)
    stdout.flush()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--x", type=int, required=True)
    parser.add_argument("--y", type=int, required=True)
    parser.add_argument("--width", type=int, required=True)
    parser.add_argument("--height", type=int, required=True)
    parser.add_argument("--frame-rate", type=int, default=60)
    args = parser.parse_args()

    try:
        bounds = parse_bounds(args)
        frame_rate = normalize_frame_rate(args.frame_rate)
        import dxcam
        from PIL import Image

        device_index, output_index = find_output(dxcam.__factory.outputs, bounds)
        camera = create_cursor_free_camera(dxcam, device_index, output_index)
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        get_cursor_info = create_cursor_info_reader(user32)
        state = {"frame_rate": frame_rate}
        stop_event = threading.Event()
        command_thread = threading.Thread(
            target=apply_commands,
            args=(sys.stdin, state, stop_event),
            daemon=True
        )
        command_thread.start()
        camera.start(target_fps=120, video_mode=True)
        next_frame_at = 0.0
        next_cursor_at = 0.0
        last_cursor_position = None
        last_timestamp = None
        while not stop_event.is_set():
            captured = camera.get_latest_frame(with_timestamp=True)
            if captured is None:
                time.sleep(0.001)
                continue
            frame, timestamp = captured
            now = time.perf_counter()
            if now >= next_cursor_at:
                cursor_position = read_cursor_position(get_cursor_info, bounds)
                if cursor_position != last_cursor_position:
                    write_cursor_position(sys.stderr, cursor_position)
                    last_cursor_position = cursor_position
                next_cursor_at = now + CURSOR_POLL_INTERVAL

            if frame is None or timestamp == last_timestamp:
                time.sleep(0.001)
                continue

            interval = 1.0 / state["frame_rate"]
            if now < next_frame_at:
                time.sleep(min(next_frame_at - now, 0.002))
                continue

            width, height, payload = encode_jpeg(frame, Image)
            write_frame(sys.stdout.buffer, width, height, payload)
            last_timestamp = timestamp
            next_frame_at = now + interval
    except Exception as error:
        print(f"Native screen capture failed: {error}", file=sys.stderr, flush=True)
        return 1
    finally:
        if "camera" in locals():
            camera.release()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
