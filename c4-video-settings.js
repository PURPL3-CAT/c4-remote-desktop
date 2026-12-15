(() => {
    const FRAME_RATES = [15, 24, 30, 60, 90, 120];
    const AUTO_FRAME_RATE = "auto";
    const DEFAULT_MAX_FRAME_RATE = 60;

    function normalizeFrameRate(value) {
        if (value === AUTO_FRAME_RATE) {
            return AUTO_FRAME_RATE;
        }
        const frameRate = Number(value);
        return FRAME_RATES.includes(frameRate) ? frameRate : AUTO_FRAME_RATE;
    }

    function getFrameRateConstraint(value) {
        const frameRate = normalizeFrameRate(value);
        return frameRate === AUTO_FRAME_RATE
            ? { max: DEFAULT_MAX_FRAME_RATE }
            : { exact: frameRate };
    }

    function configureSenderParameters(parameters, value) {
        if (!parameters || !Array.isArray(parameters.encodings) || parameters.encodings.length === 0) {
            throw new Error("The video sender has no encoding to configure.");
        }

        const frameRate = normalizeFrameRate(value);
        parameters.degradationPreference = frameRate === AUTO_FRAME_RATE
            ? "balanced"
            : "maintain-framerate";
        for (const encoding of parameters.encodings) {
            if (frameRate === AUTO_FRAME_RATE) {
                delete encoding.maxFramerate;
            } else {
                encoding.maxFramerate = frameRate;
            }
        }
        return parameters;
    }

    async function applySenderFrameRate(sender, value) {
        const parameters = configureSenderParameters(sender.getParameters(), value);
        await sender.setParameters(parameters);
    }

    const api = {
        frameRates: FRAME_RATES,
        normalizeFrameRate,
        getFrameRateConstraint,
        configureSenderParameters,
        applySenderFrameRate
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
    if (typeof window !== "undefined") {
        window.c4VideoSettings = api;
    }
})();
