function normalizeCursorPosition(point, bounds) {
    if (!point || !bounds ||
        !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y) ||
        !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) ||
        bounds.width <= 0 || bounds.height <= 0) {
        return { visible: false };
    }

    const x = point.x - bounds.x;
    const y = point.y - bounds.y;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) {
        return { visible: false };
    }

    return {
        visible: true,
        x: x / bounds.width,
        y: y / bounds.height
    };
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = { normalizeCursorPosition };
}
