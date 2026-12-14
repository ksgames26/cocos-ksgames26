export type AdOutcome =
    | "completed"
    | "skipped"
    | "closed"
    | "busy"
    | "cooldown"
    | "unavailable"
    | "failed"
    | "timeout"
    | "cancelled";

/** completed 只会由激励视频完整播放的关闭事件产生。 */
export interface PlatformAds {
    showRewarded?(adUnitId: string): Promise<AdOutcome>;
    showInterstitial?(adUnitId: string): Promise<AdOutcome>;
    /** 进入后台时撤销尚未展示的广告，不影响已展示的视频。 */
    cancelLoading(): void;
    /** 页面退出时撤销本地等待，不再接受旧回调。 */
    cancel(): void;
}

type AdClose = (result?: { isEnded?: boolean }) => void;
type AdCall = Promise<void> | void;

interface NativeAd {
    load?(): AdCall;
    show(): AdCall;
    destroy?(): AdCall;
    onLoad?(fn: () => void): void;
    offLoad?(fn: () => void): void;
    onClose(fn: AdClose): void;
    offClose?(fn: AdClose): void;
    onError(fn: () => void): void;
    offError?(fn: () => void): void;
}

export interface MiniGameAdRuntime {
    createRewardedVideoAd?(options: { adUnitId: string }): NativeAd;
    createInterstitialAd?(options: { adUnitId: string }): NativeAd;
}

function cleanup(fn: () => void): void {
    try {
        fn();
    } catch {
        // 宿主可能已经回收实例，其余监听仍需逐一解绑。
    }
}

/** 一个宿主同一时间只允许一个全屏广告，避免单例串用回调。 */
export function createPlatformAds(runtime: MiniGameAdRuntime): PlatformAds | undefined {
    if (!runtime.createRewardedVideoAd && !runtime.createInterstitialAd) return undefined;
    let cancel: (() => void) | undefined;
    let loading = false;
    let destroying = false;
    let nextInterstitial = Date.now() + 60000;

    function play(unit: string, rewarded: boolean): Promise<AdOutcome> {
        const adUnitId = unit?.trim();
        if (!adUnitId) return Promise.resolve("unavailable");
        if (cancel || destroying) return Promise.resolve("busy");
        if (!rewarded && Date.now() < nextInterstitial) return Promise.resolve("cooldown");

        return new Promise((resolve) => {
            let ad: NativeAd | undefined;
            let done = false;
            let requested = false;
            let timer: ReturnType<typeof setTimeout>;

            function finish(outcome: AdOutcome) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                loading = false;
                if (requested) nextInterstitial = Date.now() + 60000;
                if (ad) {
                    cleanup(() => ad!.offLoad?.(show));
                    cleanup(() => ad!.offError?.(fail));
                    cleanup(() => ad!.offClose?.(close));
                    cleanup(() => {
                        // 抖音的激励视频是全局单例，销毁完成之前不可重建。
                        const pending = ad!.destroy?.();
                        if (pending) {
                            destroying = true;
                            let active = true;
                            const released = () => {
                                if (!active) return;
                                active = false;
                                clearTimeout(limit);
                                destroying = false;
                            };
                            const limit = setTimeout(released, 5000);
                            pending.then(released, released);
                        }
                    });
                }
                cancel = undefined;
                resolve(outcome);
            }
            function fail() {
                finish("failed");
            }
            const close: AdClose = (data) => {
                if (!requested) return;
                finish(!rewarded ? "closed" : data?.isEnded === true ? "completed" : "skipped");
            };
            function show() {
                if (requested || done || !ad) return;
                requested = true;
                loading = false;
                clearTimeout(timer);
                timer = setTimeout(() => finish("timeout"), 180000);
                try {
                    // show 成功只表明广告已拉起，奖励以 onClose 为准。
                    const pending = ad.show();
                    if (pending) pending.catch(fail);
                } catch {
                    fail();
                }
            }

            loading = true;
            cancel = () => finish("cancelled");
            timer = setTimeout(() => finish("timeout"), rewarded ? 10000 : 1800);
            try {
                ad = rewarded
                    ? runtime.createRewardedVideoAd!({ adUnitId })
                    : runtime.createInterstitialAd!({ adUnitId });
                ad.onError(fail);
                ad.onClose(close);
                ad.onLoad?.(show);
                if (done || requested) return;
                // 插屏创建后自动加载。激励视频兼容 Promise 和仅派发 onLoad 的基础库。
                if (rewarded && ad.load) {
                    const pending = ad.load();
                    if (pending)
                        pending.then(show, () => {
                            if (!requested) fail();
                        });
                    else if (!ad.onLoad) show();
                } else if (!ad.onLoad) show();
            } catch {
                fail();
            }
        });
    }

    return {
        showRewarded: runtime.createRewardedVideoAd ? (unit) => play(unit, true) : undefined,
        showInterstitial: runtime.createInterstitialAd ? (unit) => play(unit, false) : undefined,
        cancelLoading: () => {
            if (loading) cancel?.();
        },
        cancel: () => cancel?.(),
    };
}
