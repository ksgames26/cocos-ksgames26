import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

function loadPlatform(globals = {}) {
    const modules = {};
    function load(name) {
        const source = readFileSync(
            new URL('../game-framework/services/pal/' + name + '.ts', import.meta.url),
            'utf8',
        );
        const js = ts.transpileModule(source, {
            compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                module: ts.ModuleKind.CommonJS,
                experimentalDecorators: true,
            },
        }).outputText;
        const exports = {};
        runInNewContext(js, {
            exports,
            setTimeout,
            clearTimeout,
            ...globals,
            require: (id) => {
                if (!modules[id]) throw new Error(id);
                return modules[id];
            },
        });
        return exports;
    }
    modules['./mini-game-ads'] = load('mini-game-ads');
    modules['./friend-ranking'] = load('friend-ranking');
    modules['./platform-profile'] = load('platform-profile');
    modules['./douyin-features'] = load('douyin-features');
    const platform = load('game-platform');
    modules['./game-platform'] = platform;
    modules['./impl/empty'] = { EmptyPal: class {} };
    modules['./impl/default-pal'] = { DefaultPal: class {} };
    modules.cc = {
        _decorator: { ccclass: () => (type) => type },
        sys: {
            platform: 'browser',
            Platform: { WECHAT_GAME: 'wx', BYTEDANCE_MINI_GAME: 'tt' },
            localStorage: {},
        },
    };
    return { ...platform, ...load('pal-service') };
}

const { detectGamePlatform, createMiniGamePlatform, PalService } = loadPlatform();

test('查询资料授权不弹窗，微信授权按钮按实际窗口定位，释放后忽略迟到回调', async () => {
    const events = [];
    let tapped;
    const runtime = {
        login({ success }) {
            events.push('login');
            success({ code: 'once' });
        },
        getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800 }),
        getSetting({ success }) { success({ authSetting: { 'scope.userInfo': false } }); },
        createUserInfoButton({ style }) {
            assert.deepEqual([style.left, style.top, style.width, style.height], [100, 400, 200, 80]);
            return {
                onTap(fn) { tapped = fn; },
                destroy() { events.push('destroy'); },
                show() { events.push('show'); },
            };
        },
        getUserInfo({ withCredentials, success }) {
            assert.equal(withCredentials, true);
            events.push('profile');
            success({ rawData: '{}', signature: '0'.repeat(40), encryptedData: 'unused' });
        },
    };
    const wx = createMiniGamePlatform('wechat', runtime, {}).profile;
    const tt = createMiniGamePlatform('douyin', runtime, {}).profile;
    assert.equal(tt.mountButton, undefined);
    assert.equal(await wx.authorized(), false);
    assert.deepEqual(events, []);
    const rect = { left: 0.25, top: 0.5, width: 0.5, height: 0.1 };
    const release = wx.mountButton(rect, accepted => events.push(accepted));
    release();
    tapped({ userInfo: {} });
    wx.mountButton(rect, accepted => events.push(accepted));
    tapped({});
    tapped({ userInfo: {} });
    assert.deepEqual(events, ['show', 'destroy', 'show', 'destroy', false]);
    const proof = await tt.request();
    assert.deepEqual(Object.keys(proof).sort(), ['code', 'provider', 'rawData', 'signature']);
    assert.equal(proof.provider, 'douyin');
    assert.deepEqual(events.slice(-2), ['login', 'profile']);
    runtime.getSetting = ({ fail }) => fail();
    assert.equal(await tt.authorized(), undefined);
    runtime.getUserInfo = ({ success }) => success({ userInfo: { nickName: '无签名' } });
    await assert.rejects(wx.request());
});

test('好友排行按宿主隔离，微信只发消息，抖音指定好友和总榜', async () => {
    const calls = [];
    const runtime = {
        setUserCloudStorage(options) {
            calls.push(JSON.parse(JSON.stringify(options.KVDataList)));
            options.success();
        },
        getOpenDataContext: () => ({ postMessage: (message) => calls.push(message) }),
        setImRankData(options) {
            calls.push([options.zoneId, options.dataType, options.value]);
            options.success();
            options.fail();
        },
        getImRankList(options) {
            calls.push([options.zoneId, options.relationType, options.rankType, options.rankTitle, options.suffix]);
            options.success();
        },
    };
    const wx = createMiniGamePlatform('wechat', runtime, {}).friendRanking;
    const tt = createMiniGamePlatform('douyin', runtime, {}).friendRanking;
    assert.equal(wx.showNative, undefined);
    assert.equal(tt.postMessage, undefined);
    assert.equal(createMiniGamePlatform('wechat', {}, {}).friendRanking, undefined);
    await wx.submit('win', 8);
    wx.postMessage({ type: 'show' });
    await tt.submit('win', 12);
    await tt.showNative('win', '通关榜', '关');
    assert.deepEqual(calls, [
        [{ key: 'win', value: '8' }],
        { type: 'show' },
        ['win', 0, '12'],
        ['win', 'friend', 'all', '通关榜', '关'],
    ]);
    await assert.rejects(tt.submit('win', -1));
    runtime.setImRankData = ({ fail }) => fail();
    await assert.rejects(tt.submit('win', 12));
    runtime.setUserCloudStorage = () => { throw new Error('拒绝'); };
    await assert.rejects(wx.submit('win', 8));
});

test('浏览器不使用网页 SDK，额外宿主与账号适配器各自独立', () => {
    const storage = {};
    const host = detectGamePlatform(storage, undefined, { wx: { login() {} } });
    assert.equal(host.id, 'web');
    assert.equal(host.storage, storage);
    assert.equal(host.loginCode, undefined);
    assert.equal(host.share, undefined);
    const pal = new PalService();
    const custom = { ...host, id: 'custom' };
    pal.useHost(custom);
    pal.platform({ openId: 'verified' });
    assert.equal(pal.host, custom);
    assert.equal(pal.openId, 'verified');
    pal.adaptation();
    assert.equal(pal.host, custom);
});

test('微信和抖音共存时引擎优先，指定的宿主缺失也不能串用凭证', async () => {
    const api = {
        wx: {
            login(opts) {
                assert.equal('force' in opts, false);
                opts.success({ code: 'wx-code' });
            },
        },
        tt: {
            login(opts) {
                opts.success({ code: opts.force ? 'interactive' : 'silent' });
            },
        },
    };
    const wx = detectGamePlatform({}, 'wechat', api);
    const tt = detectGamePlatform({}, 'douyin', api);
    assert.equal(await wx.loginCode(), 'wx-code');
    assert.equal(await tt.loginCode(), 'silent');
    assert.equal(await tt.loginCode({ interactive: true }), 'interactive');
    assert.equal(detectGamePlatform({}, 'wechat', { tt: api.tt }).loginCode, undefined);
});

test('匿名凭证、异常、取消和超时不发身份，不回显底层异常，迟到回调无效', async () => {
    for (const login of [
        (o) => o.success({ anonymousCode: 'device' }),
        (o) => o.success({ code: 'value', isLogin: false }),
        (o) => o.success({ code: 'unexpected spaces' }),
        (o) => o.fail({ errMsg: 'cancel' }),
        () => {
            throw new Error('internal');
        },
    ]) {
        await assert.rejects(createMiniGamePlatform('douyin', { login }, {}).loginCode(), /未能取得登录凭证/);
    }
    let expire, late;
    const lib = loadPlatform({
        setTimeout: (fn) => {
            expire = fn;
        },
    });
    const pending = lib
        .createMiniGamePlatform(
            'wechat',
            {
                login: (o) => {
                    late = o;
                },
            },
            {},
        )
        .loginCode();
    expire();
    late.success({ code: 'late' });
    await assert.rejects(pending, /超时/);
});

for (const [name, id] of [
    ['wx', 'wechat'],
    ['tt', 'douyin'],
]) {
    test(id + ' 启动参数、存档、菜单、震动、前后台事件和解绑', () => {
        const saved = new Map();
        const events = {};
        const calls = [];
        const sdk = {
            getLaunchOptionsSync: () => ({ scene: 123, query: { level: '3', bad: [1] } }),
            getStorageSync: (key) => saved.get(key) ?? '',
            setStorageSync: (key, value) => saved.set(key, value),
            removeStorageSync: (key) => saved.delete(key),
            onShow(fn) {
                events.show = fn;
            },
            onHide(fn) {
                events.hide = fn;
            },
            onShareAppMessage(fn) {
                events.share = fn;
            },
            showShareMenu() {
                calls.push('menu');
            },
            vibrateShort(opts) {
                calls.push(opts.type ?? 'short');
            },
            shareAppMessage(content) {
                calls.push(content.title);
            },
            getWindowInfo: () => ({ windowHeight: 800 }),
            getMenuButtonBoundingClientRect: () => ({ bottom: 80 }),
        };
        for (const [suffix, key] of [
            ['Show', 'show'],
            ['Hide', 'hide'],
            ['ShareAppMessage', 'share'],
        ]) {
            sdk['off' + suffix] = (fn) => {
                assert.equal(fn, events[key]);
                delete events[key];
            };
        }
        const host = detectGamePlatform({}, undefined, { [name]: sdk });
        assert.equal(host.id, id);
        assert.equal(host.launch.scene, '123');
        assert.equal(host.launch.query.level, '3');
        assert.equal(host.launch.query.bad, undefined);
        assert.equal(host.menuBottomRatio(), 0.1);
        host.storage.setItem('key', '0');
        assert.equal(host.storage.getItem('key'), '0');
        host.storage.removeItem('key');
        assert.equal(host.storage.getItem('key'), null);
        const stop = host.onVisibility((visible, options) => calls.push(visible ? options.scene : 'hide'));
        const clear = host.onShareMenu(() => ({ title: '游戏' }));
        assert.equal(events.share().title, '游戏');
        events.hide();
        events.show({ scene: 42 });
        assert.equal(host.share({ title: '测试' }), undefined);
        host.vibrateShort();
        const stale = events.hide;
        stop();
        clear();
        stop();
        clear();
        stale();
        assert.deepEqual(events, {});
        assert.deepEqual(calls, ['menu', 'hide', '42', '测试', name === 'wx' ? 'light' : 'short']);
    });
}

test('旧版宿主菜单只注册一次，重进页面不会继续使用旧回调', () => {
    let listener,
        count = 0;
    const host = createMiniGamePlatform(
        'douyin',
        {
            onShareAppMessage(fn) {
                listener = fn;
                count++;
            },
            getLaunchOptionsSync() {
                throw Error();
            },
            getMenuButtonBoundingClientRect() {
                throw Error();
            },
            vibrateShort() {
                throw Error();
            },
        },
        {},
    );
    const unbind = host.onShareMenu(() => ({ title: '旧' }));
    unbind();
    assert.equal(listener().title, '');
    host.onShareMenu(() => ({ title: '新' }));
    assert.equal(count, 1);
    assert.equal(listener().title, '新');
    assert.equal(host.menuBottomRatio(), 0);
    assert.doesNotThrow(() => host.vibrateShort());
});

function mockAds() {
    const instances = [];
    function create({ adUnitId }) {
        const events = {};
        const ad = {
            adUnitId,
            events,
            shown: 0,
            destroyed: 0,
            load() {
                this.events.Load();
                return Promise.resolve();
            },
            show() {
                this.shown++;
                return Promise.resolve();
            },
            destroy() {
                this.destroyed++;
            },
        };
        for (const event of ['Load', 'Error', 'Close']) {
            ad['on' + event] = (fn) => {
                events[event] = fn;
            };
            ad['off' + event] = (fn) => {
                if (events[event] === fn) delete events[event];
            };
        }
        instances.push(ad);
        return ad;
    }
    return { instances, createRewardedVideoAd: create, createInterstitialAd: create };
}

for (const id of ['wechat', 'douyin']) {
    test(id + ' 激励广告只接受一次有效关闭，插屏遵守启动和展示间隔', async () => {
        let now = 0;
        const sdk = mockAds();
        const { ads } = loadPlatform({ Date: { now: () => now } }).createMiniGamePlatform(id, sdk, {});
        assert.equal(await ads.showRewarded('   '), 'unavailable');
        assert.equal(await ads.showInterstitial('break'), 'cooldown');
        assert.equal(sdk.instances.length, 0);
        for (const [data, expected] of [
            [undefined, 'skipped'],
            [{ isEnded: false }, 'skipped'],
            [{ isEnded: true }, 'completed'],
        ]) {
            const result = ads.showRewarded(' video ');
            const ad = sdk.instances.at(-1);
            const close = ad.events.Close;
            assert.equal(ad.adUnitId, 'video');
            assert.equal(await ads.showRewarded('another'), 'busy');
            assert.equal(await ads.showInterstitial('break'), 'busy');
            ads.cancelLoading();
            ad.events.Load();
            assert.equal(ad.shown, 1);
            close(data);
            close({ isEnded: true });
            assert.equal(await result, expected);
            assert.deepEqual(ad.events, {});
            assert.equal(ad.destroyed, 1);
            now += 30000;
            assert.equal(await ads.showInterstitial('break'), 'cooldown');
        }
        now += 30000;
        const result = ads.showInterstitial('break');
        const ad = sdk.instances.at(-1);
        ad.events.Close({ isEnded: true });
        assert.equal(ad.shown, 0);
        ad.events.Load();
        assert.equal(ad.shown, 1);
        ad.events.Close({ isEnded: true });
        assert.equal(await result, 'closed');
        assert.equal(await ads.showInterstitial('break'), 'cooldown');
    });
}

test('广告无填充、展示异常、切后台、超时和退出后都能继续，旧回调不能发奖', async () => {
    let expire;
    const lib = loadPlatform({
        setTimeout(fn) {
            expire = fn;
        },
        clearTimeout() {},
    });
    const sdk = mockAds();
    const create = sdk.createRewardedVideoAd;
    let mode = 'failure';
    sdk.createRewardedVideoAd = (options) => {
        const ad = create(options);
        if (mode === 'failure') ad.load = () => Promise.reject(Error('no fill'));
        if (mode === 'waiting') ad.load = () => {};
        if (mode === 'unavailable')
            ad.show = () => {
                throw Error('no show');
            };
        if (mode === 'duplicate')
            ad.load = () => {
                ad.events.Load();
                return Promise.reject(Error());
            };
        return ad;
    };
    const { ads } = lib.createMiniGamePlatform('wechat', sdk, {});
    assert.equal(await ads.showRewarded('test'), 'failed');
    mode = 'unavailable';
    assert.equal(await ads.showRewarded('test'), 'failed');
    mode = 'waiting';
    for (const [act, outcome] of [
        [ads.cancelLoading, 'cancelled'],
        [() => expire(), 'timeout'],
        [ads.cancel, 'cancelled'],
        [() => sdk.instances.at(-1).events.Error(), 'failed'],
    ]) {
        const pending = ads.showRewarded('test');
        const ad = sdk.instances.at(-1);
        const { Load, Close } = ad.events;
        act();
        Load();
        Close({ isEnded: true });
        assert.equal(await pending, outcome);
        assert.equal(ad.shown, 0);
        assert.equal(ad.destroyed, 1);
    }
    mode = 'duplicate';
    const pending = ads.showRewarded('test');
    await Promise.resolve();
    sdk.instances.at(-1).events.Close({ isEnded: true });
    assert.equal(await pending, 'completed');
    const last = ads.showRewarded('test');
    ads.cancel();
    assert.equal(await last, 'cancelled');
});

test('抖音侧边栏区分冷启动、前台来源和普通分享参数，宿主未开放时隐藏入口', async () => {
    const entry = { launch_from: 'homepage', location: 'sidebar_card' };
    let visible,
        show,
        exists = false;
    const sdk = {
        getLaunchOptionsSync: () => ({ query: entry }),
        onShow: (fn) => {
            show = fn;
        },
        onHide() {},
        checkScene: (options) => options.success({ isExist: options.scene === 'sidebar' && exists }),
        navigateToScene: (options) => (options.scene === 'sidebar' ? options.success() : options.fail()),
    };
    const host = createMiniGamePlatform('douyin', sdk, {});
    assert.equal(createMiniGamePlatform('wechat', sdk, {}).sidebar, undefined);
    assert.equal(host.launch.fromSidebar, false);
    assert.equal(await host.sidebar.isSupported(), false);
    exists = true;
    assert.equal(await host.sidebar.isSupported(), true);
    assert.equal(await host.sidebar.open(), true);
    const off = host.onVisibility((_, e) => {
        visible = e.fromSidebar;
    });
    show({ query: entry });
    assert.equal(visible, false);
    show(entry);
    assert.equal(visible, true);
    show({ location: 'sidebar_card' });
    assert.equal(visible, false);
    off();
    const lib = loadPlatform({ __ksgames26Sidebar: true });
    assert.equal(lib.createMiniGamePlatform('douyin', sdk, {}).launch.fromSidebar, true);
    assert.equal(lib.createMiniGamePlatform('wechat', sdk, {}).launch.fromSidebar, false);
    sdk.getLaunchOptionsSync = () => entry;
    assert.equal(createMiniGamePlatform('douyin', sdk, {}).launch.fromSidebar, true);
});

test('抖音录屏验证时长、打断、文件和重录，分享只在玩家主动发起时调用', async () => {
    let now = 0,
        registrations = 0,
        valid = true,
        cancel = true;
    const calls = [];
    const manager = {
        onStart(fn) {
            registrations++;
            this.begin = fn;
        },
        onStop(fn) {
            this.finish = fn;
        },
        onInterruptionBegin(fn) {
            this.interrupt = fn;
        },
        onError(fn) {
            this.error = fn;
        },
        start(options) {
            assert.equal(options.duration, 120);
        },
        stop() {
            this.finish({ videoPath: 'memory.mp4' });
        },
    };
    const sdk = {
        getGameRecorderManager: () => manager,
        getFileSystemManager: () => ({ accessSync: (path) => valid && path === 'memory.mp4' }),
        shareAppMessage(options) {
            calls.push([options.channel, options.extra.videoPath, options.title]);
            if (cancel) options.fail({ errMsg: 'shareAppMessage:cancel' });
            else options.success();
        },
    };
    const lib = loadPlatform({ Date: { now: () => now } });
    assert.equal(lib.createMiniGamePlatform('wechat', sdk, {}).recorder, undefined);
    const { recorder } = lib.createMiniGamePlatform('douyin', sdk, {});
    const startup = recorder.record();
    recorder.cancel();
    manager.begin();
    assert.equal((await startup).status, 'cancelled');
    const short = recorder.record();
    assert.equal((await recorder.record()).status, 'busy');
    manager.begin();
    now += 2999;
    recorder.stop();
    assert.equal((await short).status, 'too-short');
    const interrupted = recorder.record();
    manager.begin();
    now += 5000;
    manager.interrupt();
    assert.equal((await interrupted).status, 'cancelled');
    const denied = recorder.record();
    manager.error();
    assert.equal((await denied).status, 'failed');
    const ready = recorder.record();
    manager.begin();
    now += 3200;
    manager.stop();
    const result = await ready;
    assert.equal(result.status, 'ready');
    assert.equal(recorder.state, 'idle');
    assert.equal(registrations, 1);
    assert.deepEqual(calls, []);
    valid = false;
    assert.equal(await result.clip.share('测试'), 'missing');
    assert.deepEqual(calls, []);
    valid = true;
    assert.equal(await result.clip.share('测试'), 'cancelled');
    cancel = false;
    assert.equal(await result.clip.share('重试'), 'shared');
    assert.deepEqual(calls, [
        ['video', 'memory.mp4', '测试'],
        ['video', 'memory.mp4', '重试'],
    ]);
});
