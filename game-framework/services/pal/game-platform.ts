import { createPlatformAds, MiniGameAdRuntime, PlatformAds } from "./mini-game-ads";
import { createFriendRanking, FriendRankingRuntime, PlatformFriendRanking } from "./friend-ranking";
import { createPlatformProfile, PlatformProfile, ProfileRuntime } from "./platform-profile";
import {
    createDouyinRecorder,
    createDouyinSidebar,
    DouyinRuntime,
    PlatformRecorder,
    PlatformSidebar,
    VideoShareOptions,
} from "./douyin-features";

/** 宿主提供的同步字符串存储，键不存在时返回 null。 */
export interface PlatformStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

/** 启动场景和外部传入的参数只能用作展示或导航提示。 */
export interface PlatformEntry {
    readonly scene?: string;
    /** 仅从宿主提供的入口字段识别，不读取分享 query。 */
    readonly fromSidebar?: boolean;
    readonly query: Readonly<Record<string, string>>;
}

export interface PlatformShare {
    title: string;
    imageUrl?: string;
    query?: string;
}

/** 宿主能力与游戏账号相互独立。可选方法缺失时，业务可直接隐藏对应入口。 */
export interface GamePlatform {
    readonly id: string;
    readonly storage: PlatformStorage;
    readonly launch: PlatformEntry;
    readonly ads?: PlatformAds;
    readonly recorder?: PlatformRecorder;
    readonly sidebar?: PlatformSidebar;
    readonly friendRanking?: PlatformFriendRanking;
    readonly profile?: PlatformProfile;
    /** 只取一次性 code。调用者将它交给游戏服务器换取会话。 */
    loginCode?(options?: { interactive?: boolean }): Promise<string>;
    /** 订阅前后台切换，返回解绑函数。 */
    onVisibility?(listener: (visible: boolean, entry?: PlatformEntry) => void): () => void;
    /** 玩家点击宿主菜单时再读取分享文案。 */
    onShareMenu?(content: () => PlatformShare): () => void;
    /** 只表示提交了分享请求，不能据此判定分享成功。 */
    share?(content: PlatformShare): void;
    vibrateShort?(): void;
    /** 返回从窗口顶边到系统胶囊底边的比例，供游戏换算为设计坐标。 */
    menuBottomRatio?(): number;
}

interface RuntimeEntry {
    scene?: number | string;
    launch_from?: string;
    location?: string;
    query?: Record<string, unknown>;
}

type ShowHandler = (entry?: RuntimeEntry) => void;
type ShareHandler = () => PlatformShare;

/** 只声明用到的小游戏接口。保留方法接收者，兼容使用 this 的运行时。 */
export interface MiniGameRuntime extends MiniGameAdRuntime, DouyinRuntime, FriendRankingRuntime, ProfileRuntime {
    login?(options: {
        force?: boolean;
        success(result: { code?: string; isLogin?: boolean }): void;
        fail(): void;
    }): void;
    getLaunchOptionsSync?(): RuntimeEntry;
    onShow?(handler: ShowHandler): void;
    offShow?(handler: ShowHandler): void;
    onHide?(handler: () => void): void;
    offHide?(handler: () => void): void;
    showShareMenu?(options: object): void;
    onShareAppMessage?(handler: ShareHandler): void;
    offShareAppMessage?(handler: ShareHandler): void;
    shareAppMessage?(content: PlatformShare | VideoShareOptions): void;
    vibrateShort?(options: { type?: string }): void;
    getStorageSync?(key: string): unknown;
    setStorageSync?(key: string, value: string): void;
    removeStorageSync?(key: string): void;
    getMenuButtonBoundingClientRect?(): { bottom: number };
}

function entry(raw?: RuntimeEntry): PlatformEntry {
    const query: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(raw?.query ?? {})) {
        if (typeof value === "string") query[key] = value;
    }
    return {
        scene: raw?.scene == null ? undefined : String(raw.scene),
        fromSidebar: raw?.launch_from === "homepage" && raw?.location === "sidebar_card",
        query,
    };
}

function readLaunch(runtime: MiniGameRuntime, id: MiniGameId): PlatformEntry {
    let launch: PlatformEntry;
    try {
        launch = entry(runtime.getLaunchOptionsSync?.());
    } catch {
        launch = entry();
    }
    // 抖音首次 onShow 可能早于 Cocos 的启动场景，优先采用构建钩子保留的标记。
    const early = (globalThis as { __ksgames26Sidebar?: boolean }).__ksgames26Sidebar;
    return id === "douyin" && typeof early === "boolean" ? { ...launch, fromSidebar: early } : launch;
}

function nativeStorage(runtime: MiniGameRuntime, fallback: PlatformStorage): PlatformStorage {
    if (!runtime.getStorageSync || !runtime.setStorageSync || !runtime.removeStorageSync) return fallback;
    return {
        getItem(key) {
            const value = runtime.getStorageSync!(key);
            return typeof value === "string" && value.length ? value : null;
        },
        setItem: (key, value) => runtime.setStorageSync!(key, value),
        removeItem: (key) => runtime.removeStorageSync!(key),
    };
}

type MiniGameId = "wechat" | "douyin";

function requestCode(runtime: MiniGameRuntime, id: MiniGameId, interactive: boolean): Promise<string> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(id + " 登录超时")), 10000);
        const fail = () => {
            clearTimeout(timer);
            reject(new Error(id + " 未能取得登录凭证"));
        };
        try {
            runtime.login!({
                ...(id === "douyin" ? { force: interactive } : {}),
                success(result) {
                    clearTimeout(timer);
                    // 未登录抖音时可能只返回设备匿名码，不能当作用户凭证。
                    const code = result?.code;
                    if (
                        result?.isLogin === false ||
                        typeof code !== "string" ||
                        !code ||
                        code.length > 256 ||
                        /\s/.test(code)
                    ) {
                        fail();
                        return;
                    }
                    resolve(code);
                },
                fail,
            });
        } catch {
            fail();
        }
    });
}

function menuBottomRatio(runtime: MiniGameRuntime): number {
    try {
        const rect = runtime.getMenuButtonBoundingClientRect?.();
        if (!rect) return 0;
        const info = runtime.getWindowInfo?.() ?? runtime.getSystemInfoSync?.();
        const ratio = rect.bottom / (info?.windowHeight ?? 0);
        return ratio > 0 && ratio < 1 ? ratio : 0;
    } catch {
        return 0;
    }
}

function observeVisibility(
    runtime: MiniGameRuntime,
    listener: (visible: boolean, entry?: PlatformEntry) => void,
) {
    let active = true;
    const show: ShowHandler = (data) => {
        if (active) listener(true, entry(data));
    };
    const hide = () => {
        if (active) listener(false);
    };
    const stop = () => {
        if (!active) return;
        active = false;
        // 部分旧版本没有 offShow 或 offHide，释放对业务监听器的引用。
        listener = () => {};
        runtime.offShow?.(show);
        runtime.offHide?.(hide);
    };
    try {
        runtime.onShow!(show);
        runtime.onHide!(hide);
    } catch {
        stop();
    }
    return stop;
}

// 部分基础库只有注册接口。共用一个转发器，解绑时释放对业务视图的引用。
const menus = new WeakMap<MiniGameRuntime, { content?: ShareHandler; handler: ShareHandler }>();

function bindShareMenu(runtime: MiniGameRuntime, content: ShareHandler) {
    let menu = menus.get(runtime);
    if (!menu) {
        menu = { handler: () => menu.content?.() ?? { title: "" } };
        try {
            runtime.onShareAppMessage!(menu.handler);
            menus.set(runtime, menu);
            runtime.showShareMenu?.({});
        } catch {
            // 宿主未开放分享菜单时，继续运行其他能力。
        }
    }
    menu.content = content;
    return () => {
        if (menu.content !== content) return;
        menu.content = undefined;
        if (runtime.offShareAppMessage) {
            runtime.offShareAppMessage(menu.handler);
            menus.delete(runtime);
        }
    };
}

/** 创建一个宿主适配器。业务可以通过 PalService.useHost 注入其他平台实现。 */
export function createMiniGamePlatform(
    id: MiniGameId,
    runtime: MiniGameRuntime,
    fallback: PlatformStorage,
): GamePlatform {
    return {
        id,
        storage: nativeStorage(runtime, fallback),
        launch: readLaunch(runtime, id),
        ads: createPlatformAds(runtime),
        friendRanking: createFriendRanking(id, runtime),
        profile: runtime.login ? createPlatformProfile(id, runtime, () => requestCode(runtime, id, false)) : undefined,
        recorder: id === "douyin" ? createDouyinRecorder(runtime) : undefined,
        sidebar: id === "douyin" ? createDouyinSidebar(runtime) : undefined,
        loginCode: runtime.login
            ? (options) => requestCode(runtime, id, options?.interactive === true)
            : undefined,
        onVisibility:
            runtime.onShow && runtime.onHide ? (listener) => observeVisibility(runtime, listener) : undefined,
        onShareMenu: runtime.onShareAppMessage ? (content) => bindShareMenu(runtime, content) : undefined,
        share: runtime.shareAppMessage ? (content) => runtime.shareAppMessage!(content) : undefined,
        vibrateShort: runtime.vibrateShort
            ? () => {
                  try {
                      runtime.vibrateShort!(id === "wechat" ? { type: "light" } : {});
                  } catch {
                      // 震动不可用时不能中断游戏流程。
                  }
              }
            : undefined,
        menuBottomRatio: () => menuBottomRatio(runtime),
    };
}

declare const wx: MiniGameRuntime | undefined;
declare const tt: MiniGameRuntime | undefined;

/** 优先采用引擎识别的环境，防止兼容层同时暴露两个命名空间时串用账号。 */
export function detectGamePlatform(
    fallback: PlatformStorage,
    expected?: MiniGameId,
    globals: { wx?: MiniGameRuntime; tt?: MiniGameRuntime } = {
        wx: typeof wx !== "undefined" ? wx : undefined,
        tt: typeof tt !== "undefined" ? tt : undefined,
    },
): GamePlatform {
    if (expected) {
        return createMiniGamePlatform(
            expected,
            (expected === "wechat" ? globals.wx : globals.tt) ?? {},
            fallback,
        );
    }
    if (globals.tt?.getLaunchOptionsSync) return createMiniGamePlatform("douyin", globals.tt, fallback);
    if (globals.wx?.getLaunchOptionsSync) return createMiniGamePlatform("wechat", globals.wx, fallback);
    return { id: "web", storage: fallback, launch: entry() };
}
