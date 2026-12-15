# 微信与抖音小游戏接入

## 快速接入

在项目启动时用 `Container.addInstance(PalService)` 注册一次服务。业务从公开入口 `db://ksgames26/game-framework` 获取 `Container.get(PalService)!.host`。首次访问优先采用 Creator 识别的小游戏环境，兼容同时提供 wx 和 tt 的宿主。网页预览沿用 Cocos 本地存储，未开放的原生能力为 `undefined`。

| 能力 | 微信 | 抖音 | 浏览器预览 |
| --- | --- | --- | --- |
| 本地存储 | 宿主存储 | 宿主存储 | Cocos 存储 |
| 临时登录码、前后台事件、菜单分享、胶囊避让、震动 | 按宿主能力开放 | 按宿主能力开放 | 默认无原生入口 |
| 激励视频、插屏 | 各自检查方法和广告位 | 各自检查方法和广告位 | 默认隐藏 |
| 录屏分享、侧边栏复访 | 默认隐藏 | 分别检查录屏接口和侧边栏支持状态 | 默认隐藏 |

只用广告、录屏或存储时无需先登录。项目按 `host.id` 选取自己的广告位，按能力决定按钮是否可见。账号、奖励、次数和存档策略放在业务层。

## 宿主接口

| 接口 | 约定 |
| --- | --- |
| `host.id` | 内置 wechat、douyin、web。额外平台自定标识。 |
| `host.launch` | 冷启动场景和字符串参数。来自外部的参数不得当作账号、权限或奖励凭据。 |
| `host.storage` | getItem、setItem、removeItem 按原键读写字符串。小游戏缺少整套同步存储时使用传入的存储。原生空串按无记录处理。调用者应处理禁用存储和空间不足。 |
| `host.onVisibility?.(listener)` | 收到 false 时暂停业务，true 时可读取本次进入参数。返回解绑函数，关闭页面时调用。 |
| `host.menuBottomRatio?.()` | 与内容区高度相乘得到胶囊下边界。与安全区取较大值，避免重复累加。 |
| `host.vibrateShort?.()` | 轻反馈，缺失时跳过。 |
| `host.onShareMenu?.(factory)` | 点击系统分享菜单时读取标题、可选图片和 query。当前宿主只使用最近一次注册的内容，返回解绑函数。 |
| `host.share?.(content)` | 仅在玩家主动操作后调起分享。不能据此发奖。 |
| `host.loginCode?.()` | 获取一次性凭证，10 秒超时，失败时拒绝 Promise。默认不强制拉起抖音登录，明确的登录按钮可传 `{ interactive: true }`。 |

## 好友排行榜

### 公开头像和昵称

通过 `host.profile?.authorized()` 查询当前授权状态。返回 `undefined` 表示状态未知，不能推断授权成功或已撤销。在玩家主动选择公开后，微信首次授权用 `mountButton(bounds, callback)` 覆盖相同用途的按钮，位置和宽高使用窗口比例。切页、隐藏、关闭时调用返回的解绑函数。抖音直接在确认操作中发起申请。

`await host.profile.request()` 获取新的临时码和带签名资料，立即交给已登录的自有 HTTP 接口校验。禁止记录或本地持久化凭证与签名原文，平台密钥只在服务器配置。世界榜的公开选择和恢复默认由游戏处理。

### 平台好友榜

通过 `PalService.host.friendRanking` 判断是否支持好友榜。宿主缺少相关接口时该属性为 `undefined`。调用 `await friendRanking.submit(key, score)` 提交正整数成绩，业务负责决定指标、提交时机和去重。写入失败要独立处理，不阻塞游戏结算。

- 微信把键值写入 `wx.setUserCloudStorage`。游戏配置自己的开放数据域和 `cc.SubContextView`，用 `friendRanking.postMessage?.(message)` 通知子域绘制或清空画布。好友信息留在开放数据域。
- 抖音先完成宿主登录，再用 `await friendRanking.showNative?.(key, title, suffix)` 打开原生好友总榜。读写共用同一个 `zoneId`。基础库 2.70.0 起提供排行榜，3.5.0 起支持分区。依赖测试与生产分区隔离时应使用支持分区的版本。
- 好友排序、可见范围和授权服从平台。世界榜、玩家资料及游戏奖励由业务另行处理。

## 广告

微信和抖音通过 `host.ads` 调用原生广告。项目决定广告位、展示场景和奖励，框架只返回 `AdOutcome`。界面按对应方法和广告位 ID 是否存在显示入口。未配置或能力缺失时正常游戏，不提供模拟奖励。

| 调用 | 处理方式 |
| --- | --- |
| `await host.ads?.showRewarded?.(adUnitId)` | 玩家明确选择后调用。仅收到完整观看的关闭事件才返回 `completed`。提前关闭或没有完整标志返回 `skipped`。 |
| `await host.ads?.showInterstitial?.(adUnitId)` | 在关卡切换等自然间隔调用。正常关闭返回 `closed`，所有结果均应继续游戏。 |
| `host.ads?.cancelLoading()` | 进入后台时取消尚未展示的请求，保留已拉起的广告。 |
| `host.ads?.cancel()` | 界面销毁时结束本地等待，忽略迟到的回调。 |

两个广告共用并发保护。宿主创建后的首分钟以及上一次全屏广告关闭后的一分钟内，插屏返回 `cooldown`。激励和插屏的加载等待上限分别为 10 秒和 1.8 秒。`busy`、`unavailable`、`failed`、`timeout`、`cancelled` 都不发奖。详见抖音[激励视频说明](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/open-ability/ad/incentive-ads)和[插屏说明](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/ads/interstitial-ad/interstitial-ad-notice)。

下面的函数供玩家确认观看后调用。调用方只在返回 `completed` 时执行一次发奖，并在请求期间禁用重复点击。插屏关闭返回 `closed`，不经过发奖流程。

```ts
import type { AdOutcome, GamePlatform } from 'db://ksgames26/game-framework';

export async function watchRewarded(host: GamePlatform, unit: string): Promise<AdOutcome> {
    const id = unit.trim();
    if (!id || !host.ads?.showRewarded) return 'unavailable';
    return host.ads.showRewarded(id);
}
```

## 抖音录屏与侧边栏

- 玩家点录屏时发起 `host.recorder?.record()`，保留返回的 Promise。另一次点击调用 `stop()`，也可等待宿主自动结束。最长录制 120 秒，少于 3 秒返回 `too-short`。页面关闭调用 `cancel()` 丢弃录制。仅当结果为 `ready` 时显示分享入口，在玩家点分享后调用 `result.clip.share(title)`。文件失效返回 `missing`，提示重录。详见[抖音录屏分享指南](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/guide/contactus/record-share)。
- `await host.sidebar?.isSupported()` 为真时展示入口。玩家点击后可调用 `host.sidebar.open()`。跳转成功仅表示已打开入口。业务在首次启动读取 `host.launch.fromSidebar`，后续以 `onVisibility` 返回的最新前台参数为准。仅识别宿主最外层的 `launch_from=homepage` 和 `location=sidebar_card`，忽略分享 query。领取次数和存档归业务管理。
- 按[抖音侧边栏接入指南](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/open-ability/Introduction-for-tech)在启动时同步监听。框架目录执行 `pnpm build`，在 Creator 中启用或重载扩展后完整构建抖音小游戏。`source/builder.ts` 注册 `source/douyin-entry.ts`，在引擎载入前监听首次 `tt.onShow`，只缓存来源标记。无需修改生成的 `game.js`。

首次显示时读取冷启动来源。每次回到前台都用最新参数覆盖上次结果。下面的 `update` 只刷新界面，实际领取时由业务再检查支持状态和领取记录。拥有广告和录屏流程的页面关闭时，调用返回的清理函数。

```ts
import type { GamePlatform } from 'db://ksgames26/game-framework';

export function bindPlatformPage(host: GamePlatform, update: (fromSidebar: boolean) => void) {
    update(host.launch.fromSidebar === true);
    const off = host.onVisibility?.((visible, entry) => {
        if (visible) {
            update(entry?.fromSidebar === true);
        } else {
            host.ads?.cancelLoading();
            host.recorder?.stop();
        }
    });
    return () => {
        off?.();
        host.ads?.cancel();
        host.recorder?.cancel();
    };
}
```

## 新增宿主

实现 `GamePlatform` 并在打开业务界面前注入。无需给玩法代码增加分支。可选能力通过是否存在判断。

```ts
import { Container, GamePlatform, PalService } from 'db://ksgames26/game-framework';

export function installHost(platform: GamePlatform): void {
    Container.addInstance(PalService).useHost(platform);
}
```

对符合 wx 或 tt 规范的运行时，也可以用 `createMiniGamePlatform(id, runtime, fallbackStorage)` 创建适配器。宿主对象按原始接收者调用，便于测试和嵌入其他容器。切换实现之前，先清理已有宿主上的订阅。

## 登录边界

`PalService.platform(pal)` 继续设置项目账号适配器，`useHost` 只影响宿主。SDK 取码不会创建游戏会话。项目选服后取得新的临时 code，交给自己的服务端校验并换取会话。禁止在客户端配置 AppSecret、使用设备匿名标识冒充玩家、记录或重放登录码。

使用配套的 Colyseus 登录服时，先选择开放的原服，再用 `C2S_PlatformLogin` 发送 `provider`、`realmId` 和 `code`。内置登录服接受的 `provider` 为 `wechat` 或 `douyin`。客户端应检查宿主和 `loginCode` 的可用性，收到 `S2C_Login` 后核对原服并按席位进入 GS。平台登录返回空的 `loginToken`，再次登录时重新取码。协议由消费项目生成。

- 微信接口核对可参阅[微信小游戏官方类型定义](https://github.com/wechat-miniprogram/minigame-api-typings)。
- 抖音接口见[登录](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/open-capacity/log-in/tt-login)与[系统菜单分享](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/javascript-api/open-capacity/retweet/tt-on-share-app-message)。

## 验收清单

1. 在框架目录运行 `pnpm build`、`pnpm test:runtime`。平台测试使用模拟宿主，无需配置真实广告位或密钥。
2. 在浏览器和未配置广告位的小游戏里确认原生入口按能力隐藏，正常游戏流程仍可完成。
3. 在微信和抖音分别验证完整观看、提前关闭、无填充、加载中退后台和关闭页面。确认插屏失败也能继续流程。
4. 抖音完整构建后检查 `game.js` 中只有一处 `ksgames26:sidebar-entry` 标记。分别检查普通进入、侧边栏冷启动和热返回，确认分享参数不能触发领取。
5. 在抖音验证录屏过短、停止、重录、文件失效和取消分享。仅在明确点击分享后拉起发布流程。开发者工具和真机结果分开记录。
