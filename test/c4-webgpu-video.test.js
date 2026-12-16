const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
    getInterpolationPhase,
    getOutputSize,
    normalizeScale
} = require("../c4-webgpu-video");

test("accepts only supported conventional upscale factors", () => {
    assert.equal(normalizeScale("1.5"), 1.5);
    assert.equal(normalizeScale(2), 2);
    assert.equal(normalizeScale("ai"), 1);
    assert.equal(normalizeScale(4), 1);
});

test("caps the scaled canvas dimensions to the graphics device limit", () => {
    assert.deepEqual(getOutputSize(1920, 1080, 2, 2000), {
        width: 2000,
        height: 1125
    });
    assert.deepEqual(getOutputSize(640, 360, 1, 2000), {
        width: 640,
        height: 360
    });
});

test("computes a one-frame-delayed interpolation phase and clamps its endpoints", () => {
    assert.equal(getInterpolationPhase(120, 100, 120), 0);
    assert.equal(getInterpolationPhase(130, 100, 120), 0.5);
    assert.equal(getInterpolationPhase(150, 100, 120), 1);
    assert.equal(getInterpolationPhase(120, 100, 100), 1);
});
