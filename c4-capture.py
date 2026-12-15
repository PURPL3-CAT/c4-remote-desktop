#!/usr/bin/env python3
import argparse
import io
import json
import os
import struct
import sys
import threading
import time


MAX_FRAME_BYTES = 64 * 1024 * 1024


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
        last_timestamp = None
        while not stop_event.is_set():
            captured = camera.get_latest_frame(with_timestamp=True)
            if captured is None:
                time.sleep(0.001)
                continue
            frame, timestamp = captured
            if frame is None or timestamp == last_timestamp:
                time.sleep(0.001)
                continue

            now = time.perf_counter()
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
