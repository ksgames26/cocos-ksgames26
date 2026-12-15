/** 微信由开放数据域绘制，抖音由宿主拉起好友总榜。好友信息不返回游戏主域。 */
export interface PlatformFriendRanking {
    /** 微信的存储键或抖音的分区标识。数值越大排名越高。 */
    submit(key: string, score: number): Promise<void>;
    showNative?(key: string, title: string, suffix: string): Promise<void>;
    postMessage?(message: object): void;
}

type Callbacks = {
    success(): void;
    fail(): void;
};

export interface FriendRankingRuntime {
    setUserCloudStorage?(options: Callbacks & { KVDataList: { key: string; value: string }[] }): void;
    getOpenDataContext?(): { postMessage(message: object): void };
    setImRankData?(options: Callbacks & { zoneId: string; dataType: 0; value: string }): void;
    getImRankList?(
        options: Callbacks & {
            zoneId: string;
            dataType: 0;
            rankType: "all";
            relationType: "friend";
            rankTitle: string;
            suffix: string;
        },
    ): void;
}

function call(invoke: (options: Callbacks) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        const fail = () => {
            clearTimeout(timer);
            reject(new Error("好友排行暂不可用"));
        };
        const timer = setTimeout(fail, 10000);
        try {
            invoke({
                success() {
                    clearTimeout(timer);
                    resolve();
                },
                fail,
            });
        } catch {
            fail();
        }
    });
}

/** 抖音调用前需完成宿主登录。微信需在构建时配置开放数据域。 */
export function createFriendRanking(
    id: "wechat" | "douyin",
    runtime: FriendRankingRuntime,
): PlatformFriendRanking | undefined {
    const submit = async (key: string, score: number) => {
        if (!key || !Number.isSafeInteger(score) || score <= 0 || score >= 2147483647) {
            throw new RangeError("排行分数或键无效");
        }
        const value = String(score);
        return call((callbacks) => {
            if (id === "wechat") {
                runtime.setUserCloudStorage!({ KVDataList: [{ key, value }], ...callbacks });
            } else {
                runtime.setImRankData!({ zoneId: key, dataType: 0, value, ...callbacks });
            }
        });
    };
    if (id === "wechat" && runtime.setUserCloudStorage && runtime.getOpenDataContext) {
        return {
            submit,
            postMessage: (message) => runtime.getOpenDataContext!().postMessage(message),
        };
    }
    if (id === "douyin" && runtime.setImRankData && runtime.getImRankList) {
        return {
            submit,
            showNative: (key, title, suffix) =>
                call((callbacks) =>
                    runtime.getImRankList!({
                        zoneId: key,
                        dataType: 0,
                        rankType: "all",
                        relationType: "friend",
                        rankTitle: title,
                        suffix,
                        ...callbacks,
                    }),
                ),
        };
    }
    return undefined;
}
