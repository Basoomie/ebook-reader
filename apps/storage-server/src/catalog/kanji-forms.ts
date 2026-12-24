/**
 * The same kanji written another way (did-you-mean.ts): old and new forms (旧字体, 新字体) and
 * print variants. Checked 2026-12-24 against the old/new tables of Wikipedia's "Kyūjitai" page.
 * Each group's first form is the common one. Only forms of one kanji belong here, never two
 * words (闇 and 暗). Compatibility ideographs are left out: NFKC (fold.ts) already joins them.
 */
const GROUPS = `
  亜亞 悪惡 圧壓 囲圍 医醫 為爲 壱壹 隠隱 栄榮 営營 衛衞 駅驛 円圓 塩鹽 縁緣
  艶艷 応應 欧歐 殴毆 桜櫻 奥奧 横橫 温溫 穏穩 仮假 価價 画畫 会會 絵繪 壊壞
  懐懷 拡擴 殻殼 覚覺 学學 岳嶽 楽樂 渇渴 巻卷 陥陷 勧勸 寛寬 関關 歓歡 観觀
  気氣 帰歸 亀龜 偽僞 戯戲 犠犧 旧舊 拠據 挙擧 峡峽 挟挾 狭狹 郷鄕 暁曉 区區
  勲勳 薫薰 径徑 茎莖 恵惠 掲揭 渓溪 経經 蛍螢 軽輕 継繼 鶏鷄 芸藝 撃擊 県縣
  倹儉 剣劍劔 険險 圏圈 検檢 献獻 権權 顕顯 験驗 厳嚴 広廣 効效 恒恆 黄黃
  号號 国國 黒黑 砕碎 済濟 斎齋 剤劑 桟棧 蚕蠶 惨慘 賛贊 残殘 歯齒 児兒 辞辭
  湿濕 実實 写寫 釈釋 寿壽 収收 従從 渋澁 獣獸 縦縱 粛肅 処處 緒緖 叙敍 将將
  称稱 渉涉 焼燒 証證 条條 状狀 乗乘 浄淨 剰剩 畳疊 縄繩 壌壤 嬢孃 譲讓 醸釀
  触觸 嘱囑 真眞 寝寢 慎愼 尽盡 図圖 粋粹 酔醉 穂穗 随隨 髄髓 枢樞 数數 瀬瀨
  声聲 斉齊 静靜 窃竊 摂攝 専專 浅淺 戦戰 践踐 銭錢 潜潛 繊纖 禅禪 双雙 壮壯
  争爭 荘莊 捜搜 挿插 巣巢 装裝 総總 騒騷 蔵藏 臓臟 即卽 属屬 続續 堕墮 対對
  体體 帯帶 滞滯 台臺 滝瀧 択擇 沢澤 担擔 単單 胆膽 団團 断斷 弾彈 遅遲 痴癡
  虫蟲 昼晝 鋳鑄 庁廳 聴聽 勅敕 鎮鎭 逓遞 鉄鐵 転轉 点點 伝傳 党黨 盗盜 灯燈
  当當 闘鬭鬪 徳德 独獨 読讀 届屆 弐貳 悩惱 脳腦 覇霸 廃廢 拝拜 売賣 麦麥
  発發 髪髮 抜拔 蛮蠻 浜濱 瓶甁 仏佛 払拂 併倂 並竝 餅餠 変變 辺邊邉 舗舖
  歩步 宝寶 豊豐 褒襃 翻飜 毎每 万萬 満滿 黙默 訳譯 薬藥 与與 誉譽 揺搖 様樣
  謡謠 遥遙 瑶瑤 来來 頼賴 乱亂 覧覽 竜龍 両兩 猟獵 緑綠 塁壘 涙淚 励勵 礼禮
  霊靈 齢齡 恋戀 炉爐 労勞 楼樓 録錄 湾灣 晩晚 凛凜 高髙 島嶋嶌 吉𠮷 淵渕
  桧檜 萌萠 曽曾 鴎鷗 蝋蠟 掴摑 頬頰 填塡 剥剝 噛嚙 蝉蟬 涜瀆 祷禱 繋繫 醤醬
  呑吞 叱𠮟 痩瘦 躯軀 麺麵 顛顚 箪簞 繍繡 莱萊 屡屢 焔焰 迩邇 尭堯 祢禰 槙槇
  清淸 青靑 晋晉 聡聰 稲稻 撹攪 籠篭 桑桒 富冨 峰峯 館舘 船舩 野埜 糸絲 欠缺
  余餘 予豫 弁辨瓣辯 痒癢 嘘噓 倶俱 頚頸 遡溯 彦彥 巌巖 秘祕 穣穰 涼凉 群羣
  裏裡 略畧 松枩 杯盃 雁鴈 鵞鵝 猫貓 鼠鼡 薮藪 諌諫 鯵鰺 雑雜 唖啞 姫姬 概槪
  缶罐 虚虛 研硏 参參 奨奬獎 増增 徴徵 弥彌 戻戾 暦曆 歴歷 錬鍊 郎郞 園薗
  駆驅駈 亘亙 晃晄 禄祿 穎頴 麹麴 鹸鹼 蒋蔣 掻搔 屏屛 并幷 濾沪 芦蘆 弯彎
  鉱鑛砿礦 讃讚 醗醱 溌潑 輌輛 崎﨑嵜
`;

export const KANJI_GROUPS: readonly (readonly string[])[] = GROUPS.trim()
  .split(/\s+/)
  .map((group) => [...group]);

const COMMON = new Map<string, string>();
for (const group of KANJI_GROUPS) for (const kanji of group) COMMON.set(kanji, group[0]);

/** The text with every listed kanji in its common form, code point for code point. */
export function commonForms(text: string): string {
  let out = '';
  for (const char of text) out += COMMON.get(char) ?? char;
  return out;
}

export function hasKanjiForms(text: string): boolean {
  for (const char of text) if (COMMON.has(char)) return true;
  return false;
}
