const assert = require("node:assert/strict");
const { test } = require("node:test");
const { preferVideoCodecs } = require("../c4-video-codecs");

function videoPayloads(sdp) {
    return sdp.match(/^m=video .+$/m)[0].split(/\s+/).slice(3);
}

const sampleSdp = [
    "v=0",
    "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99 100 101",
    "a=rtpmap:96 VP8/90000",
    "a=rtpmap:97 rtx/90000",
    "a=fmtp:97 apt=96",
    "a=rtpmap:98 VP9/90000",
    "a=rtpmap:99 rtx/90000",
    "a=fmtp:99 apt=98",
    "a=rtpmap:100 H264/90000",
    "a=rtpmap:101 rtx/90000",
    "a=fmtp:101 apt=100"
].join("\r\n");

test("prefers H.264, VP9, then VP8 while keeping RTX with its codec", () => {
    assert.deepEqual(videoPayloads(preferVideoCodecs(sampleSdp)), ["100", "101", "98", "99", "96", "97"]);
});

test("puts the controller-requested codec first and retains the other fallbacks", () => {
    assert.deepEqual(videoPayloads(preferVideoCodecs(sampleSdp, "vp9")), ["98", "99", "100", "101", "96", "97"]);
    assert.deepEqual(videoPayloads(preferVideoCodecs(sampleSdp, "vp8")), ["96", "97", "100", "101", "98", "99"]);
});

test("preserves audio sections and leaves unlisted video codecs as fallbacks", () => {
    const sdp = [
        "v=0",
        "m=audio 9 UDP/TLS/RTP/SAVPF 111",
        "a=rtpmap:111 opus/48000/2",
        "m=video 9 UDP/TLS/RTP/SAVPF 102 96 98",
        "a=rtpmap:102 AV1/90000",
        "a=rtpmap:96 VP8/90000",
        "a=rtpmap:98 H264/90000"
    ].join("\n");

    const result = preferVideoCodecs(sdp);
    assert.match(result, /^m=audio 9 UDP\/TLS\/RTP\/SAVPF 111\n/m);
    assert.deepEqual(videoPayloads(result), ["98", "96", "102"]);
});

test("returns SDP unchanged when no video media section exists", () => {
    const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";

    assert.equal(preferVideoCodecs(sdp), sdp);
});
