/** 只给已鉴权的 HTTP 接口使用，不持久化这些一次性字段。 */
export interface PlatformProfileProof {
    provider: "wechat" | "douyin";
    code: string;
    rawData: string;
    signature: string;
}

/** 按钮在游戏窗口内的位置和大小，均为 0 到 1 的比例。 */
export interface ProfileBounds {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface PlatformProfile {
    /** 只查询授权状态，不发起授权。查询失败返回未知。 */
    authorized(): Promise<boolean | undefined>;
    /** 微信授权按钮覆盖明确标识的交互区，返回释放函数。 */
    mountButton?(bounds: ProfileBounds, result: (accepted: boolean) => void): () => void;
    /** 用户主动选择公开资料后调用。微信未授权时先使用原生按钮。 */
    request(): Promise<PlatformProfileProof>;
}

interface UserButton {
    onTap(callback: (result: { userInfo?: unknown }) => void): void;
    show(): void;
    destroy(): void;
}

export interface ProfileRuntime {
    getSetting?(options: {
        success(value: { authSetting?: Record<string, boolean> }): void;
        fail(): void;
    }): void;
    getUserInfo?(options: {
        withCredentials: true;
        success(value: { rawData?: string; signature?: string }): void;
        fail(): void;
    }): void;
    createUserInfoButton?(options: { type: "text"; text: string; style: object }): UserButton;
    getWindowInfo?(): { windowHeight: number; windowWidth?: number };
    getSystemInfoSync?(): { windowHeight: number; windowWidth?: number };
}

function request<T>(invoke: (success: (value: T) => void, fail: () => void) => void, ms: number) {
    return new Promise<T>((resolve, reject) => {
        const fail = () => {
            clearTimeout(timer);
            reject(new Error("无法获取平台授权资料"));
        };
        const timer = setTimeout(fail, ms);
        try {
            invoke((value) => {
                clearTimeout(timer);
                resolve(value);
            }, fail);
        } catch {
            fail();
        }
    });
}

function mount(runtime: ProfileRuntime, bounds: ProfileBounds, result: (ok: boolean) => void) {
    const info = runtime.getWindowInfo?.() ?? runtime.getSystemInfoSync?.();
    const w = info?.windowWidth;
    const h = info?.windowHeight;
    if (
        !w ||
        !h ||
        ![bounds.left, bounds.top, bounds.width, bounds.height].every(
            (value) => Number.isFinite(value) && value >= 0 && value <= 1,
        )
    )
        throw new Error("无效的授权按钮位置");
    const button = runtime.createUserInfoButton!({
        type: "text",
        text: "",
        style: {
            left: bounds.left * w,
            top: bounds.top * h,
            width: bounds.width * w,
            height: bounds.height * h,
            backgroundColor: "rgba(0,0,0,0)",
            color: "rgba(0,0,0,0)",
            borderWidth: 0,
        },
    });
    let active = true;
    const release = () => {
        if (!active) return;
        active = false;
        button.destroy();
    };
    try {
        button.onTap((value) => {
            if (!active) return;
            release();
            result(!!value?.userInfo);
        });
        button.show();
    } catch (e) {
        release();
        throw e;
    }
    return release;
}

/** 平台资料能力独立于登录。获取资料使用新的临时码，避免复用已消费的登录码。 */
export function createPlatformProfile(
    provider: "wechat" | "douyin",
    runtime: ProfileRuntime,
    login: () => Promise<string>,
): PlatformProfile | undefined {
    if (!runtime.getUserInfo || !runtime.getSetting) return;
    return {
        authorized: () =>
            request<boolean | undefined>((success, fail) => {
                runtime.getSetting!({
                    success(result) {
                        const state = result?.authSetting?.["scope.userInfo"];
                        success(typeof state === "boolean" ? state : undefined);
                    },
                    fail,
                });
            }, 1800).catch(() => undefined),
        mountButton:
            provider === "wechat" && runtime.createUserInfoButton
                ? (bounds, result) => mount(runtime, bounds, result)
                : undefined,
        async request() {
            const code = await login();
            return request<PlatformProfileProof>((success, fail) => {
                runtime.getUserInfo!({
                    withCredentials: true,
                    success(value) {
                        const { rawData, signature } = value ?? {};
                        if (
                            typeof rawData !== "string" ||
                            !rawData ||
                            rawData.length > 8192 ||
                            typeof signature !== "string" ||
                            !/^[a-f0-9]{40}$/i.test(signature)
                        ) {
                            fail();
                            return;
                        }
                        success({ provider, code, rawData, signature });
                    },
                    fail,
                });
            }, 30000);
        },
    };
}
