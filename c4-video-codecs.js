(() => {
    const supportedCodecs = ["h264", "vp9", "vp8"];

    function getCodecOrder(requestedCodec) {
        const preferredCodec = supportedCodecs.includes(requestedCodec) ? requestedCodec : "h264";
        return [preferredCodec, ...supportedCodecs.filter(codec => codec !== preferredCodec)];
    }

    function preferVideoCodecs(sdp, requestedCodec = "h264") {
        if (typeof sdp !== "string") {
            return sdp;
        }

        const preferredCodecs = getCodecOrder(requestedCodec);
        const lines = sdp.split(/\r?\n/);
        for (let sectionStart = 0; sectionStart < lines.length;) {
            let sectionEnd = sectionStart + 1;
            while (sectionEnd < lines.length && !lines[sectionEnd].startsWith("m=")) {
                sectionEnd += 1;
            }

            const mediaLine = lines[sectionStart];
            if (mediaLine.startsWith("m=video ")) {
                const fields = mediaLine.trim().split(/\s+/);
                const payloads = fields.slice(3);
                const codecs = new Map();
                const retransmissionTargets = new Map();

                for (const line of lines.slice(sectionStart + 1, sectionEnd)) {
                    const codecMatch = line.match(/^a=rtpmap:(\S+)\s+([^/]+)/i);
                    if (codecMatch) {
                        codecs.set(codecMatch[1], codecMatch[2].toLowerCase());
                    }
                    const targetMatch = line.match(/^a=fmtp:(\S+)\s+.*\bapt=(\d+)/i);
                    if (targetMatch) {
                        retransmissionTargets.set(targetMatch[1], targetMatch[2]);
                    }
                }

                const originalOrder = new Map(payloads.map((payload, index) => [payload, index]));
                const rank = payload => {
                    const codec = codecs.get(payload);
                    if (codec === "rtx") {
                        const targetCodec = codecs.get(retransmissionTargets.get(payload));
                        const targetRank = preferredCodecs.indexOf(targetCodec);
                        return targetRank === -1 ? preferredCodecs.length : targetRank + 0.5;
                    }
                    const codecRank = preferredCodecs.indexOf(codec);
                    return codecRank === -1 ? preferredCodecs.length + 1 : codecRank;
                };
                fields.splice(3, payloads.length, ...payloads.sort((left, right) =>
                    rank(left) - rank(right) || originalOrder.get(left) - originalOrder.get(right)
                ));
                lines[sectionStart] = fields.join(" ");
            }

            sectionStart = sectionEnd;
        }

        return lines.join(sdp.includes("\r\n") ? "\r\n" : "\n");
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { preferVideoCodecs, getCodecOrder };
    }
    if (typeof window !== "undefined") {
        window.c4VideoCodecs = { prefer: preferVideoCodecs, getOrder: getCodecOrder };
    }
})();
