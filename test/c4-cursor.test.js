const assert = require("node:assert/strict");
const { test } = require("node:test");
const { normalizeCursorPosition } = require("../c4-cursor");

test("normalizes cursor coordinates within an offset display", () => {
    assert.deepEqual(
        normalizeCursorPosition({ x: 700, y: 450 }, { x: 100, y: 50, width: 1200, height: 800 }),
        { visible: true, x: 0.5, y: 0.5 }
    );
});

test("hides cursor coordinates outside the captured display", () => {
    assert.deepEqual(
        normalizeCursorPosition({ x: 99, y: 450 }, { x: 100, y: 50, width: 1200, height: 800 }),
        { visible: false }
    );
});

test("rejects invalid display bounds", () => {
    assert.deepEqual(
        normalizeCursorPosition({ x: 0, y: 0 }, { x: 0, y: 0, width: 0, height: 800 }),
        { visible: false }
    );
});
