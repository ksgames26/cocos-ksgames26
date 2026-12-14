import { DefaultPal } from "./impl/default-pal";
import { EmptyPal } from "./impl/empty";
import { ILoginAdapter, IPal } from "./ipal";
import { detectGamePlatform, GamePlatform } from "./game-platform";
import { _decorator, sys } from "cc";
const { ccclass } = _decorator;

@ccclass("PalService")
export class PalService implements IPal {
    private _pal: IPal = new EmptyPal();

    private _host?: GamePlatform;

    /** 运行环境独立于账号适配器。注册自定义登录流程不影响宿主能力。 */
    public get host(): GamePlatform {
        if (!this._host) {
            const target =
                sys.platform === sys.Platform.WECHAT_GAME
                    ? "wechat"
                    : sys.platform === sys.Platform.BYTEDANCE_MINI_GAME
                      ? "douyin"
                      : undefined;
            this._host = detectGamePlatform(sys.localStorage, target);
        }
        return this._host;
    }

    /** 在业务订阅宿主事件前注入其他平台或测试替身。 */
    public useHost(host: GamePlatform): void {
        this._host = host;
    }

    set adapter(adapter: ILoginAdapter) {
        this._pal.adapter = adapter;
    }

    get adapter(): ILoginAdapter {
        return this._pal.adapter;
    }

    /**
     * 自动适配平台
     *
     * 会根据运行时参数自动适配平台
     *
     * @memberof PalService
     */
    public adaptation(): void {
        this._pal = new DefaultPal();
    }

    public get openId(): string {
        return this._pal.openId;
    }

    /**
     * 强制设置为某个平台
     *
     * @param {IPal} pal
     * @memberof PalService
     */
    public platform(pal: IPal): void {
        this._pal = pal;
    }

    public async login<T>(username?: string, password?: string): Promise<T> {
        const result = await this._pal.login(username, password);
        return result as T;
    }

    public async logout(): Promise<void> {
        await this._pal.logout();
    }
}
