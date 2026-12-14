/** 只返回本次录制的短片，分享由玩家另外触发。 */
export interface GameClip {
    share(title: string): Promise<"shared" | "missing" | "cancelled" | "failed">;
}

export type RecordingResult =
    | { status: "ready"; clip: GameClip }
    | { status: "failed" | "too-short" | "cancelled" | "busy" };

export interface PlatformRecorder {
    readonly state: "idle" | "starting" | "recording" | "stopping";
    record(): Promise<RecordingResult>;
    stop(): void;
    cancel(): void;
}

export interface PlatformSidebar {
    isSupported(): Promise<boolean>;
    /** 仅表示已拉起入口，不能用来判断任务完成。 */
    open(): Promise<boolean>;
}

type StopHandler = (result: { videoPath?: string }) => void;
type Callback = () => void;

interface GameRecorderManager {
    start(options: { duration: number }): void;
    stop(): void;
    onStart(fn: Callback): void;
    offStart?(fn: Callback): void;
    onStop(fn: StopHandler): void;
    offStop?(fn: StopHandler): void;
    onError(fn: Callback): void;
    offError?(fn: Callback): void;
    onInterruptionBegin?(fn: Callback): void;
    offInterruptionBegin?(fn: Callback): void;
}

export interface VideoShareOptions {
    title: string;
    channel: "video";
    extra: { videoPath: string };
    success(): void;
    fail(error?: { errMsg?: string }): void;
}

export interface DouyinRuntime {
    getGameRecorderManager?(): GameRecorderManager;
    getFileSystemManager?(): {
        accessSync?(path: string): boolean | void;
        access?(options: { path: string; success: Callback; fail: Callback }): void;
    };
    checkScene?(options: {
        scene: "sidebar";
        success(value: { isExist?: boolean }): void;
        fail: Callback;
    }): void;
    navigateToScene?(options: { scene: "sidebar"; success: Callback; fail: Callback }): void;
}

function check(invoke: (ok: Callback, fail: Callback) => void): Promise<boolean> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 5000);
        const finish = (result: boolean) => {
            clearTimeout(timer);
            resolve(result);
        };
        try {
            invoke(
                () => finish(true),
                () => finish(false),
            );
        } catch {
            finish(false);
        }
    });
}

export function createDouyinSidebar(runtime: DouyinRuntime): PlatformSidebar | undefined {
    if (!runtime.checkScene || !runtime.navigateToScene) return undefined;
    return {
        isSupported: () =>
            check((ok, fail) =>
                runtime.checkScene!({
                    scene: "sidebar",
                    success: (data) => (data?.isExist === true ? ok() : fail()),
                    fail,
                }),
            ),
        open: () => check((success, fail) => runtime.navigateToScene!({ scene: "sidebar", success, fail })),
    };
}

type VideoRuntime = DouyinRuntime & { shareAppMessage?(options: VideoShareOptions): void };

function makeClip(runtime: VideoRuntime, videoPath: string): GameClip {
    let sharing = false;
    return {
        async share(title) {
            if (sharing) return "failed";
            sharing = true;
            try {
                // 失效的临时路径可能令宿主转到拍摄页，分享前必须确认文件仍存在。
                const fs = runtime.getFileSystemManager!();
                const exists = await check((ok, fail) => {
                    if (fs.accessSync) {
                        if (fs.accessSync(videoPath) === false) fail();
                        else ok();
                    } else if (fs.access) fs.access({ path: videoPath, success: ok, fail });
                    else fail();
                });
                if (!exists) return "missing";
                return await new Promise<"shared" | "failed" | "cancelled">((resolve) => {
                    const timer = setTimeout(() => resolve("failed"), 120000);
                    const finish = (value: "shared" | "failed" | "cancelled") => {
                        clearTimeout(timer);
                        resolve(value);
                    };
                    try {
                        runtime.shareAppMessage!({
                            title,
                            channel: "video",
                            extra: { videoPath },
                            success: () => finish("shared"),
                            fail: (error) =>
                                finish(/cancel/i.test(error?.errMsg ?? "") ? "cancelled" : "failed"),
                        });
                    } catch {
                        finish("failed");
                    }
                });
            } catch {
                return "missing";
            } finally {
                sharing = false;
            }
        },
    };
}

interface CaptureEvents {
    start: Callback;
    stop: StopHandler;
    error: Callback;
    interrupt: Callback;
}

// 部分基础库的全局录屏管理器没有 off 接口。每个管理器只挂一组转发器，结束时释放本轮回调。
function bindRecorder(manager: GameRecorderManager) {
    const binding: { events?: CaptureEvents } = {};
    manager.onStart(() => binding.events?.start());
    manager.onStop((result) => binding.events?.stop(result));
    manager.onError(() => binding.events?.error());
    manager.onInterruptionBegin?.(() => binding.events?.interrupt());
    return binding;
}

/** 按需启动录屏，最长两分钟。关闭、打断或超时时丢弃本次片段。 */
export function createDouyinRecorder(runtime: VideoRuntime): PlatformRecorder | undefined {
    if (!runtime.getGameRecorderManager || !runtime.shareAppMessage || !runtime.getFileSystemManager)
        return undefined;
    let state: PlatformRecorder["state"] = "idle";
    let stop: ((discard: boolean) => void) | undefined;
    const bindings = new WeakMap<GameRecorderManager, ReturnType<typeof bindRecorder>>();

    return {
        get state() {
            return state;
        },
        stop() {
            stop?.(false);
        },
        cancel() {
            stop?.(true);
        },
        record() {
            if (state !== "idle") return Promise.resolve({ status: "busy" });
            state = "starting";
            return new Promise<RecordingResult>((resolve) => {
                let manager: GameRecorderManager;
                let binding: ReturnType<typeof bindRecorder>;
                let began: number | undefined;
                let discard = false;
                let done = false;
                let timer = setTimeout(expire, 10000);

                function finish(result: RecordingResult) {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    stop = undefined;
                    state = "idle";
                    if (binding) binding.events = undefined;
                    resolve(discard ? { status: "cancelled" } : result);
                }
                function expire() {
                    if (done) return;
                    finish({ status: "cancelled" });
                    try {
                        manager?.stop();
                    } catch {
                        /* 宿主可能已经自动停止。 */
                    }
                }
                function onStart() {
                    if (done || state !== "starting") return;
                    state = "recording";
                    began = Date.now();
                    clearTimeout(timer);
                    timer = setTimeout(expire, 130000);
                    if (discard) requestStop(true);
                }
                function onError() {
                    finish({ status: "failed" });
                }
                function onStop(result: { videoPath?: string }) {
                    if (done) return;
                    if (began === undefined || Date.now() - began < 3000) finish({ status: "too-short" });
                    else if (!result?.videoPath?.trim()) onError();
                    else finish({ status: "ready", clip: makeClip(runtime, result.videoPath) });
                }
                function requestStop(cancel: boolean) {
                    // 等待启动或停止回调，避免上一次的停止事件被下一轮录制收到。
                    if (done) return;
                    if (cancel || state === "starting") discard = true;
                    if (state !== "recording") return;
                    state = "stopping";
                    clearTimeout(timer);
                    timer = setTimeout(expire, 8000);
                    try {
                        manager.stop();
                    } catch {
                        onError();
                    }
                }
                stop = requestStop;
                try {
                    manager = runtime.getGameRecorderManager!();
                    binding = bindings.get(manager) ?? bindRecorder(manager);
                    bindings.set(manager, binding);
                    binding.events = {
                        start: onStart,
                        stop: onStop,
                        error: onError,
                        interrupt: () => requestStop(true),
                    };
                    manager.start({ duration: 120 });
                } catch {
                    onError();
                }
            });
        },
    };
}
