(function (root) {
    "use strict";

    const SUPPORTED_SCALES = new Set([1, 1.5, 2]);
    const FLOW_SCALE = 8;

    function normalizeScale(value) {
        const scale = Number(value);
        return SUPPORTED_SCALES.has(scale) ? scale : 1;
    }

    function getOutputSize(width, height, scale, maxDimension) {
        const requestedScale = normalizeScale(scale);
        const limit = Number.isFinite(maxDimension) && maxDimension > 0
            ? maxDimension
            : 4096;
        const actualScale = Math.min(requestedScale, limit / width, limit / height);
        return {
            width: Math.max(1, Math.floor(width * actualScale)),
            height: Math.max(1, Math.floor(height * actualScale))
        };
    }

    function getInterpolationPhase(now, previousTimestamp, currentTimestamp) {
        const frameDuration = currentTimestamp - previousTimestamp;
        if (!Number.isFinite(frameDuration) || frameDuration <= 0) {
            return 1;
        }
        return Math.max(0, Math.min(1,
            (now - frameDuration - previousTimestamp) / frameDuration));
    }

    const flowShader = `
        @group(0) @binding(0) var previousFrame: texture_2d<f32>;
        @group(0) @binding(1) var currentFrame: texture_2d<f32>;
        @group(0) @binding(2) var linearSampler: sampler;
        @group(0) @binding(3) var flowOutput: texture_storage_2d<rgba8unorm, write>;

        @compute @workgroup_size(8, 8)
        fn estimateFlow(@builtin(global_invocation_id) id: vec3<u32>) {
            let flowSize = textureDimensions(flowOutput);
            if (id.x >= flowSize.x || id.y >= flowSize.y) {
                return;
            }

            let sourceSize = vec2<f32>(textureDimensions(currentFrame));
            let uv = (vec2<f32>(id.xy) + vec2<f32>(0.5)) / vec2<f32>(flowSize);
            let center = uv * sourceSize;
            var bestError = 1000000.0;
            var bestOffset = vec2<f32>(0.0);

            var dy: i32 = -4;
            loop {
                if (dy > 4) {
                    break;
                }
                var dx: i32 = -4;
                loop {
                    if (dx > 4) {
                        break;
                    }
                    var error = 0.0;
                    var patchY: i32 = -2;
                    loop {
                        if (patchY > 2) {
                            break;
                        }
                        var patchX: i32 = -2;
                        loop {
                            if (patchX > 2) {
                                break;
                            }
                            let patchOffset = vec2<f32>(f32(patchX), f32(patchY)) / sourceSize;
                            let currentColor = textureSampleLevel(
                                currentFrame, linearSampler, uv + patchOffset, 0.0).rgb;
                            let previousColor = textureSampleLevel(
                                previousFrame,
                                linearSampler,
                                uv + patchOffset + vec2<f32>(f32(dx), f32(dy)) / sourceSize,
                                0.0).rgb;
                            let difference = abs(currentColor - previousColor);
                            error += difference.r + difference.g + difference.b;
                            patchX += 2;
                        }
                        patchY += 2;
                    }
                    if (error < bestError) {
                        bestError = error;
                        bestOffset = vec2<f32>(f32(dx), f32(dy));
                    }
                    dx += 2;
                }
                dy += 2;
            }

            let motion = -bestOffset;
            textureStore(flowOutput, vec2<i32>(id.xy),
                vec4<f32>((motion + vec2<f32>(8.0)) / 16.0, 0.0, 1.0));
        }
    `;

    const renderShader = `
        struct Parameters {
            viewport: vec2<f32>,
            phase: f32,
            interpolate: f32,
        };

        @group(0) @binding(0) var previousFrame: texture_2d<f32>;
        @group(0) @binding(1) var currentFrame: texture_2d<f32>;
        @group(0) @binding(2) var flowTexture: texture_2d<f32>;
        @group(0) @binding(3) var linearSampler: sampler;
        @group(0) @binding(4) var<uniform> parameters: Parameters;

        @vertex
        fn vertexMain(@builtin(vertex_index) vertexIndex: u32) -> @builtin(position) vec4<f32> {
            var positions = array<vec2<f32>, 3>(
                vec2<f32>(-1.0, -1.0),
                vec2<f32>(3.0, -1.0),
                vec2<f32>(-1.0, 3.0)
            );
            let position = positions[vertexIndex];
            return vec4<f32>(position, 0.0, 1.0);
        }

        @fragment
        fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
            let uv = position.xy / parameters.viewport;
            if (parameters.interpolate < 0.5) {
                return textureSample(currentFrame, linearSampler, uv);
            }

            let sourceSize = vec2<f32>(textureDimensions(currentFrame));
            let encodedFlow = textureSample(flowTexture, linearSampler, uv).rg;
            let motion = encodedFlow * 16.0 - vec2<f32>(8.0);
            let phase = parameters.phase;
            let previousUv = uv - motion * phase / sourceSize;
            let currentUv = uv + motion * (1.0 - phase) / sourceSize;
            let previousColor = textureSample(previousFrame, linearSampler, previousUv);
            let currentColor = textureSample(currentFrame, linearSampler, currentUv);
            return mix(previousColor, currentColor, phase);
        }
    `;

    class WebGpuVideoRenderer {
        constructor(canvas, context, onStatus) {
            this.canvas = canvas;
            this.context = context;
            this.onStatus = onStatus;
            this.state = "idle";
            this.initialization = null;
            this.device = null;
            this.gpuCanvas = null;
            this.gpuContext = null;
            this.currentTexture = null;
            this.previousTexture = null;
            this.flowTexture = null;
            this.frameBindGroup = null;
            this.renderBindGroup = null;
            this.hasFrame = false;
            this.previousTimestamp = 0;
            this.currentTimestamp = 0;
            this.frameWidth = 0;
            this.frameHeight = 0;
            this.flowTimestamp = null;
            this.outputWidth = 0;
            this.outputHeight = 0;
        }

        setStatus(message) {
            this.onStatus(message);
        }

        initialize() {
            if (this.initialization) {
                return this.initialization;
            }
            this.state = "initializing";
            this.setStatus("Starting WebGPU…");
            this.initialization = this.setup().then(() => {
                this.state = "ready";
                this.setStatus("WebGPU ready. Optical flow and conventional scaling are available.");
            }).catch(error => {
                this.state = "failed";
                this.setStatus(`WebGPU unavailable: ${error.message}. The regular video preview remains active.`);
                throw error;
            });
            return this.initialization;
        }

        async setup() {
            if (!navigator.gpu) {
                throw new Error("this runtime does not expose navigator.gpu");
            }
            const adapter = await navigator.gpu.requestAdapter();
            if (!adapter) {
                throw new Error("no compatible graphics adapter was found");
            }
            this.device = await adapter.requestDevice();
            this.maxTextureDimension = this.device.limits.maxTextureDimension2D;
            this.gpuCanvas = document.createElement("canvas");
            this.gpuContext = this.gpuCanvas.getContext("webgpu");
            if (!this.gpuContext) {
                throw new Error("a WebGPU canvas context could not be created");
            }

            const format = navigator.gpu.getPreferredCanvasFormat();
            this.gpuContext.configure({
                device: this.device,
                format,
                alphaMode: "opaque"
            });
            this.sampler = this.device.createSampler({
                addressModeU: "clamp-to-edge",
                addressModeV: "clamp-to-edge",
                magFilter: "linear",
                minFilter: "linear"
            });
            this.uniformBuffer = this.device.createBuffer({
                size: 16,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
            });

            const flowModule = this.device.createShaderModule({ code: flowShader });
            this.flowPipeline = await this.device.createComputePipelineAsync({
                layout: "auto",
                compute: { module: flowModule, entryPoint: "estimateFlow" }
            });
            const renderModule = this.device.createShaderModule({ code: renderShader });
            this.renderPipeline = await this.device.createRenderPipelineAsync({
                layout: "auto",
                vertex: { module: renderModule, entryPoint: "vertexMain" },
                fragment: {
                    module: renderModule,
                    entryPoint: "fragmentMain",
                    targets: [{ format }]
                },
                primitive: { topology: "triangle-list" }
            });
            this.device.lost.then(info => {
                this.state = "failed";
                this.setStatus(`WebGPU device lost: ${info.message || info.reason}. The regular video preview remains active.`);
            });
            this.device.addEventListener("uncapturederror", event => this.fail(event.error));
        }

        createFrameTextures(width, height) {
            [this.currentTexture, this.previousTexture, this.flowTexture].forEach(texture => {
                if (texture) {
                    texture.destroy();
                }
            });
            const frameUsage = GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.COPY_SRC;
            this.currentTexture = this.device.createTexture({
                size: { width, height },
                format: "rgba8unorm",
                usage: frameUsage
            });
            this.previousTexture = this.device.createTexture({
                size: { width, height },
                format: "rgba8unorm",
                usage: frameUsage
            });
            this.flowWidth = Math.max(1, Math.ceil(width / FLOW_SCALE));
            this.flowHeight = Math.max(1, Math.ceil(height / FLOW_SCALE));
            this.flowTexture = this.device.createTexture({
                size: { width: this.flowWidth, height: this.flowHeight },
                format: "rgba8unorm",
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
            });
            this.frameBindGroup = this.device.createBindGroup({
                layout: this.flowPipeline.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: this.previousTexture.createView() },
                    { binding: 1, resource: this.currentTexture.createView() },
                    { binding: 2, resource: this.sampler },
                    { binding: 3, resource: this.flowTexture.createView() }
                ]
            });
            this.renderBindGroup = this.device.createBindGroup({
                layout: this.renderPipeline.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: this.previousTexture.createView() },
                    { binding: 1, resource: this.currentTexture.createView() },
                    { binding: 2, resource: this.flowTexture.createView() },
                    { binding: 3, resource: this.sampler },
                    { binding: 4, resource: { buffer: this.uniformBuffer } }
                ]
            });
            this.frameWidth = width;
            this.frameHeight = height;
            this.hasFrame = false;
            this.flowTimestamp = null;
        }

        submitFrame(video, timestamp, interpolate) {
            if (this.state !== "ready" || !video.videoWidth || !video.videoHeight) {
                return;
            }
            try {
                if (video.videoWidth !== this.frameWidth || video.videoHeight !== this.frameHeight) {
                    this.createFrameTextures(video.videoWidth, video.videoHeight);
                }
                const size = { width: this.frameWidth, height: this.frameHeight };
                if (this.hasFrame) {
                    const encoder = this.device.createCommandEncoder();
                    encoder.copyTextureToTexture(
                        { texture: this.currentTexture },
                        { texture: this.previousTexture },
                        size
                    );
                    this.device.queue.submit([encoder.finish()]);
                    this.previousTimestamp = this.currentTimestamp;
                } else {
                    this.previousTimestamp = timestamp;
                }
                this.device.queue.copyExternalImageToTexture(
                    { source: video },
                    { texture: this.currentTexture },
                    size
                );
                if (!this.hasFrame) {
                    this.device.queue.copyExternalImageToTexture(
                        { source: video },
                        { texture: this.previousTexture },
                        size
                    );
                }
                this.currentTimestamp = timestamp;
                this.hasFrame = true;
                if (interpolate) {
                    this.computeFlow();
                }
            } catch (error) {
                this.fail(error);
            }
        }

        computeFlow() {
            if (this.state !== "ready" || !this.hasFrame) {
                return;
            }
            try {
                const encoder = this.device.createCommandEncoder();
                const pass = encoder.beginComputePass();
                pass.setPipeline(this.flowPipeline);
                pass.setBindGroup(0, this.frameBindGroup);
                pass.dispatchWorkgroups(Math.ceil(this.flowWidth / 8), Math.ceil(this.flowHeight / 8));
                pass.end();
                this.device.queue.submit([encoder.finish()]);
                this.flowTimestamp = this.currentTimestamp;
            } catch (error) {
                this.fail(error);
            }
        }

        fail(error) {
            this.state = "failed";
            this.setStatus(`WebGPU video processing failed: ${error.message}. The regular video preview remains active.`);
            console.error("WebGPU video processing failed:", error);
        }

        render(video, options, now) {
            if (!video.videoWidth || !video.videoHeight) {
                return;
            }
            const usesExperiment = options.interpolate || options.scale > 1;
            if (!usesExperiment) {
                this.setCanvasSize(options.nativeWidth, options.nativeHeight);
                this.context.imageSmoothingEnabled = false;
                this.context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
                return;
            }

            const output = getOutputSize(
                video.videoWidth,
                video.videoHeight,
                options.scale,
                this.maxTextureDimension
            );
            this.setCanvasSize(output.width, output.height);
            this.context.imageSmoothingEnabled = options.scale > 1;
            this.context.imageSmoothingQuality = "high";

            if (this.state === "idle") {
                this.initialize().catch(error => console.error("Could not initialize WebGPU video processing:", error));
            }
            if (this.state !== "ready" || !this.hasFrame) {
                this.context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
                return;
            }
            if (options.interpolate && this.flowTimestamp !== this.currentTimestamp) {
                this.computeFlow();
            }
            if (this.state !== "ready") {
                this.context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
                return;
            }
            if (this.gpuCanvas.width !== output.width || this.gpuCanvas.height !== output.height) {
                this.gpuCanvas.width = output.width;
                this.gpuCanvas.height = output.height;
                this.outputWidth = output.width;
                this.outputHeight = output.height;
            }

            const phase = options.interpolate
                ? getInterpolationPhase(now, this.previousTimestamp, this.currentTimestamp)
                : 1;
            try {
                this.device.queue.writeBuffer(this.uniformBuffer, 0, new Float32Array([
                    output.width,
                    output.height,
                    phase,
                    options.interpolate ? 1 : 0
                ]));
                const encoder = this.device.createCommandEncoder();
                const pass = encoder.beginRenderPass({
                    colorAttachments: [{
                        view: this.gpuContext.getCurrentTexture().createView(),
                        clearValue: { r: 0, g: 0, b: 0, a: 1 },
                        loadOp: "clear",
                        storeOp: "store"
                    }]
                });
                pass.setPipeline(this.renderPipeline);
                pass.setBindGroup(0, this.renderBindGroup);
                pass.draw(3);
                pass.end();
                this.device.queue.submit([encoder.finish()]);
                this.context.drawImage(this.gpuCanvas, 0, 0, this.canvas.width, this.canvas.height);
            } catch (error) {
                this.fail(error);
                this.context.drawImage(video, 0, 0, this.canvas.width, this.canvas.height);
            }
        }

        setCanvasSize(width, height) {
            if (this.canvas.width !== width || this.canvas.height !== height) {
                this.canvas.width = width;
                this.canvas.height = height;
            }
        }
    }

    const api = {
        create(canvas, context, onStatus) {
            return new WebGpuVideoRenderer(canvas, context, onStatus);
        },
        getInterpolationPhase,
        getOutputSize,
        normalizeScale
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        root.c4WebGpuVideo = api;
    }
})(typeof window !== "undefined" ? window : globalThis);
