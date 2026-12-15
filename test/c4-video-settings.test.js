const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
    configureSenderParameters,
    getFrameRateConstraint,
    normalizeFrameRate
} = require("../c4-video-settings");

test("normalizes the auto mode and supported frame rates", () => {
    assert.equal(normalizeFrameRate("auto"), "auto");
    assert.equal(normalizeFrameRate("60"), 60);
    assert.equal(normalizeFrameRate(120), 120);
    assert.equal(normalizeFrameRate(75), "auto");
});

test("uses a 60 fps ceiling for auto and an exact constraint for a selected rate", () => {
    assert.deepEqual(getFrameRateConstraint("auto"), { max: 60 });
    assert.deepEqual(getFrameRateConstraint(30), { exact: 30 });
});

test("prioritizes a selected frame rate over resolution in sender parameters", () => {
    const parameters = { encodings: [{}, {}] };
    assert.equal(configureSenderParameters(parameters, 60), parameters);
    assert.equal(parameters.degradationPreference, "maintain-framerate");
    assert.deepEqual(parameters.encodings, [{ maxFramerate: 60 }, { maxFramerate: 60 }]);
});

test("restores automatic sender adaptation", () => {
    const parameters = {
        degradationPreference: "maintain-framerate",
        encodings: [{ maxFramerate: 30 }]
    };
    configureSenderParameters(parameters, "auto");
    assert.equal(parameters.degradationPreference, "balanced");
    assert.deepEqual(parameters.encodings, [{}]);
});

test("rejects sender parameters without a video encoding", () => {
    assert.throws(
        () => configureSenderParameters({ encodings: [] }, 30),
        /no encoding to configure/
    );
});
