import type { Localized } from "../../../i18n";
import type { SourceId } from "./sources";

/**
 * Growth guide content by age band, from the reviewed "宝宝 0–24 个月成长关键点".
 * Milestones for 2, 4, 6, 9, 12, 15, 18 and 24
 * months follow the CDC checklists; warning signs are the NHC 预警征象 for 3, 6,
 * 8, 12, 18 and 24 months. Items without a guideline behind them are "common".
 */
/** The content has been professionally reviewed (reported by get_milestones). */
export const GUIDE_REVIEWED = true;

export type GuideItem = { id: string; text: Localized<string>; sources: SourceId[] };

export type AgeBand = {
  id: string;
  /** Inclusive lower bound in completed months. */
  from: number;
  /** Exclusive upper bound; null = no upper bound. */
  to: number | null;
  title: Localized<string>;
  milestones: GuideItem[];
  activities: GuideItem[];
  notes: GuideItem[];
  /** See a doctor when any of these is true (NHC 预警征象). */
  warnings: GuideItem[];
};

const item = (id: string, zh: string, en: string, ...sources: SourceId[]): GuideItem => ({ id, text: { "zh-CN": zh, en }, sources });

const SKIN = item("skin_to_skin", "多做肌肤接触，哭闹时及时回应，建立安全感", "Lots of skin-to-skin contact; respond to crying promptly", "nhc", "aap");
const NO_SCREENS = item("no_screens", "2 岁以内不建议看屏幕", "No screens before age 2", "nhc");

export const AGE_BANDS: AgeBand[] = [
  {
    id: "m0",
    from: 0,
    to: 1,
    title: { "zh-CN": "0–1 个月", en: "0–1 month" },
    milestones: [
      item("m0_faces", "能注视 20–30 cm 处的人脸", "Looks at faces 20–30 cm away", "common"),
      item("m0_sounds", "听到大声会惊跳或安静下来", "Startles or quiets at loud sounds", "common"),
      item("m0_head", "趴着时能短暂抬头、把头转向一侧", "Briefly lifts head and turns it to one side on tummy", "common"),
    ],
    activities: [
      SKIN,
      item("tummy_time", "趴趴：每天 2–3 次、每次 3–5 分钟，清醒且有大人看着", "Tummy time 2–3 times a day, 3–5 minutes each, awake and supervised", "aap"),
      item("bw_cards", "看黑白卡几分钟，放在 20–30 cm 处；人脸本身就是最好的「卡」", "Look at black-and-white cards for a few minutes, 20–30 cm away; a face works best", "common"),
      item("talk_face", "面对面说话、唱歌", "Talk and sing face to face", "common"),
    ],
    notes: [
      item("safe_sleep", "安全睡眠：仰卧，硬而平的独立床铺，床上只有床笠；至少前 6 个月同房不同床", "Safe sleep: on the back, on a firm flat separate surface with only a fitted sheet; share a room, not a bed, for at least 6 months", "aap"),
      item("vitamin_d", "维生素 D：足月儿出生后数日起每天 400 IU（遵医嘱）", "Vitamin D: 400 IU a day from the first days of life (term babies; follow your doctor)", "nhc", "aap"),
    ],
    warnings: [],
  },
  {
    id: "m1",
    from: 1,
    to: 3,
    title: { "zh-CN": "1–2 个月", en: "1–2 months" },
    milestones: [
      item("m2_smile", "被逗时会微笑", "Smiles when you talk to or smile at them", "cdc"),
      item("m2_sounds", "发出哭以外的声音", "Makes sounds other than crying", "cdc"),
      item("m2_loud", "对大的声音有反应", "Reacts to loud sounds", "cdc"),
      item("m2_watch", "眼睛跟着你移动", "Watches you as you move", "cdc"),
      item("m2_head", "趴着时能抬头", "Holds head up when on tummy", "cdc"),
    ],
    activities: [
      SKIN,
      item("tummy_time", "趴趴：满 7 周时每天累计 15–30 分钟", "Tummy time: build up to 15–30 minutes a day by 7 weeks", "aap"),
      item("tracking_cards", "追视卡或红球：在 20–30 cm 处慢慢左右移动", "Tracking cards or a red ball: move slowly side to side, 20–30 cm away", "common"),
      item("talk_turns", "回应宝宝的声音，轮流「对话」", "Answer their sounds and take turns \"talking\"", "common"),
    ],
    notes: [],
    warnings: [],
  },
  {
    id: "m3",
    from: 3,
    to: 4,
    title: { "zh-CN": "3 个月", en: "3 months" },
    milestones: [
      item("m3_forearms", "趴着时用前臂撑起上身", "Pushes up on forearms on tummy", "common"),
      item("m3_hands", "手常张开，会把手放进嘴里", "Hands often open; brings hands to mouth", "common"),
      item("m3_sound", "听到声音会寻找", "Turns to look for sounds", "common"),
      item("m3_laugh", "会咯咯笑", "Chuckles", "common"),
    ],
    activities: [
      item("grasp", "抓握：把摇铃放进宝宝手里", "Grasping: put a rattle in their hand", "common"),
      item("find_sound", "听声寻源：在头两侧轻摇响铃", "Find the sound: shake a bell on either side of their head", "common"),
      item("mirror", "照镜子、竖抱看周围", "Mirror play; hold upright to look around", "common"),
      item("tummy_toy", "趴趴时在前方放玩具", "Put a toy in front of them during tummy time", "common"),
    ],
    notes: [],
    warnings: [
      item("w3_loud", "对很大的声音没有反应", "No reaction to very loud sounds", "nhc"),
      item("w3_smile", "逗引时不发音或不会微笑", "Makes no sounds or does not smile when engaged", "nhc"),
      item("w3_faces", "不注视人脸，不追视移动的人或物品", "Does not look at faces or follow moving people or objects", "nhc"),
      item("w3_head", "俯卧时不会抬头", "Cannot lift head when lying on tummy", "nhc"),
    ],
  },
  {
    id: "m4",
    from: 4,
    to: 5,
    title: { "zh-CN": "4 个月", en: "4 months" },
    milestones: [
      item("m4_smile", "主动微笑引起你注意", "Smiles on their own to get your attention", "cdc"),
      item("m4_coo", "发出「哦、啊」声，你说话时会回应", "Coos and makes sounds back when you talk", "cdc"),
      item("m4_head", "被抱着时头能稳住", "Holds head steady without support when held", "cdc"),
      item("m4_elbows", "趴着时用手肘或前臂撑起", "Pushes up onto elbows or forearms on tummy", "cdc"),
      item("m4_toy", "会把手放进嘴里，能握住放在手里的玩具", "Brings hands to mouth; holds a toy put in their hand", "cdc"),
    ],
    activities: [
      item("reach", "够取：在上方或侧方放玩具，让宝宝伸手去打、去抓", "Reaching: hang toys above or beside them to swat and grab", "common"),
      item("roll_prep", "侧身躺着玩，用玩具在一侧引导翻身", "Side-lying play; use a toy to coax a roll", "common"),
      item("textures", "给不同质地的安全玩具摸", "Offer safe toys with different textures", "common"),
      item("pause_reply", "宝宝发声后停一下再回应，练习轮流说话", "Pause after their sounds, then answer: practice taking turns", "common"),
    ],
    notes: [
      item("iron", "母乳喂养的宝宝：AAP 建议 4 个月起每天补铁 1 mg/kg，直到吃上含铁辅食；请问医生", "Breastfed babies: AAP advises 1 mg/kg of iron a day from 4 months until iron-rich foods start; ask your doctor", "aap"),
    ],
    warnings: [],
  },
  {
    id: "m5",
    from: 5,
    to: 6,
    title: { "zh-CN": "5 个月", en: "5 months" },
    milestones: [
      item("m5_roll", "从趴着翻到躺着", "Rolls from tummy to back", "common"),
      item("m5_mouth", "双手抓东西，什么都往嘴里放", "Grabs with both hands and puts everything in the mouth", "common"),
      item("m5_people", "认出熟悉的人，开始大声笑", "Recognizes familiar people; laughs out loud", "common"),
    ],
    activities: [
      item("roll_practice", "翻身练习：在地垫上用玩具引导两个方向翻", "Rolling practice: use toys on a play mat to coax rolls both ways", "common"),
      item("peekaboo", "躲猫猫", "Peek-a-boo", "common"),
      item("naming", "给物品和动作命名：「这是杯子」", "Name things and actions: \"This is a cup\"", "common"),
      item("cloth_books", "一起看布书、硬纸板书", "Look at cloth and board books together", "common"),
    ],
    notes: [
      item("no_alone_bed", "会翻身后不要单独留在床上或沙发上", "Once rolling, never leave them alone on a bed or sofa", "common"),
      item("small_items", "收好小物件和纽扣电池", "Put away small objects and button batteries", "common"),
    ],
    warnings: [],
  },
  {
    id: "m6",
    from: 6,
    to: 7,
    title: { "zh-CN": "6 个月", en: "6 months" },
    milestones: [
      item("m6_people", "认识熟悉的人", "Knows familiar people", "cdc"),
      item("m6_mirror", "喜欢照镜子", "Likes to look at self in a mirror", "cdc"),
      item("m6_turns", "和你轮流发声", "Takes turns making sounds with you", "cdc"),
      item("m6_reach", "伸手抓想要的玩具", "Reaches to grab a toy they want", "cdc"),
      item("m6_roll", "从趴着翻到躺着", "Rolls from tummy to back", "cdc"),
      item("m6_sit", "坐着时用手撑着", "Leans on hands to support themselves when sitting", "cdc"),
    ],
    activities: [
      item("solids", "满 6 个月添加辅食，从富含铁的食物开始；6–9 个月每天 1–2 次", "Start solids at 6 months with iron-rich foods; 1–2 meals a day at 6–9 months", "nhc"),
      item("supported_sit", "扶坐、靠坐，双手传递玩具", "Supported sitting; pass toys hand to hand", "common"),
      item("name_call", "叫名字，等宝宝转头回应", "Call their name and wait for them to turn", "common"),
      item("read_books", "每天读绘本", "Read picture books every day", "common"),
    ],
    notes: [],
    warnings: [
      item("w6_sounds", "发音少，不会笑出声", "Makes few sounds; does not laugh out loud", "nhc"),
      item("w6_reach", "不会伸手抓物", "Does not reach for objects", "nhc"),
      item("w6_fist", "紧握拳松不开", "Fists stay tightly clenched", "nhc"),
      item("w6_sit", "不能扶坐", "Cannot sit with support", "nhc"),
    ],
  },
  {
    id: "m7",
    from: 7,
    to: 9,
    title: { "zh-CN": "7–8 个月", en: "7–8 months" },
    milestones: [
      item("m7_sit", "不用支撑能独坐", "Sits without support", "common"),
      item("m7_pass", "玩具能从一只手传到另一只手", "Passes toys from one hand to the other", "common"),
      item("m7_name", "对名字有反应，能区分熟人和生人", "Responds to their name; tells familiar people from strangers", "common"),
      item("m7_crawl", "开始腹爬或手膝爬（也有宝宝跳过爬）", "Starts to crawl (some babies skip crawling)", "common"),
    ],
    activities: [
      item("crawling", "爬行：在地垫上把玩具放在稍远处", "Crawling: place toys just out of reach on a mat", "common"),
      item("hide_find", "当着宝宝把玩具藏在布下，让他找", "Hide a toy under a cloth while they watch and let them find it", "common"),
      item("finger_food", "软烂、条状的手指食物自己抓着吃", "Soft finger foods they can hold and feed themselves", "common"),
    ],
    notes: [
      item("motor_window_sit", "独坐的正常范围约 3.8–9.2 个月，手膝爬约 5.2–13.5 个月", "Sitting alone usually comes between 3.8 and 9.2 months; hands-and-knees crawling between 5.2 and 13.5 months", "who"),
      item("home_safety", "居家安全：插座保护、楼梯栅栏、桌角防撞", "Baby-proofing: outlet covers, stair gates, corner guards", "common"),
    ],
    warnings: [
      item("w8_sound", "听到声音无应答", "Does not respond to sounds", "nhc"),
      item("w8_strangers", "不会区分生人和熟人", "Does not tell strangers from familiar people", "nhc"),
      item("w8_pass", "双手间不会传递玩具", "Cannot pass toys between hands", "nhc"),
      item("w8_sit", "不会独坐", "Cannot sit alone", "nhc"),
    ],
  },
  {
    id: "m9",
    from: 9,
    to: 10,
    title: { "zh-CN": "9 个月", en: "9 months" },
    milestones: [
      item("m9_shy", "怕生、黏人", "Is shy or clingy around strangers", "cdc"),
      item("m9_name", "叫名字会看过来", "Looks when you call their name", "cdc"),
      item("m9_babble", "发出「mamama」「bababa」", "Makes sounds like \"mamama\" and \"babababa\"", "cdc"),
      item("m9_arms", "举起双手要抱", "Lifts arms up to be picked up", "cdc"),
      item("m9_look", "东西掉了会找", "Looks for objects dropped out of sight", "cdc"),
      item("m9_sit", "自己坐起来，不用支撑坐稳", "Gets to sitting by themselves and sits without support", "cdc"),
    ],
    activities: [
      item("solids_more", "辅食增至每天 2–3 次", "Solids 2–3 times a day", "nhc"),
      item("point_name", "宝宝看向或指向什么，就说出它的名字", "Name whatever they look at or point to", "common"),
      item("imitate", "模仿游戏：拍手、挥手、点头", "Copycat games: clap, wave, nod", "common"),
      item("pull_stand", "扶着家具练习站", "Practice standing while holding furniture", "common"),
    ],
    notes: [],
    warnings: [],
  },
  {
    id: "m10",
    from: 10,
    to: 12,
    title: { "zh-CN": "10–11 个月", en: "10–11 months" },
    milestones: [
      item("m10_cruise", "扶着家具站起来，沿着家具横走", "Pulls up and cruises along furniture", "common"),
      item("m10_pincer", "用拇指和食指捏起小东西", "Picks up small things between thumb and finger", "common"),
      item("m10_wave", "模仿挥手再见、拍手欢迎", "Copies waving bye-bye and clapping", "common"),
      item("m10_no", "听懂「不行」和自己的名字", "Understands \"no\" and their name", "common"),
    ],
    activities: [
      item("solids_more", "辅食每天 2–3 次", "Solids 2–3 times a day", "nhc"),
      item("pinch_food", "给切成安全大小的软烂小块食物（不给整颗坚果、葡萄）", "Offer soft bite-size pieces (no whole nuts or grapes)", "common"),
      item("in_out", "放进去、拿出来：把积木放进篮子再倒出来", "In and out: put blocks in a basket and tip them out", "common"),
      item("simple_asks", "简单指令：「把球给妈妈」，配合手势", "Simple requests with gestures: \"Give the ball to Mom\"", "common"),
    ],
    notes: [],
    warnings: [],
  },
  {
    id: "m12",
    from: 12,
    to: 15,
    title: { "zh-CN": "12 个月", en: "12 months" },
    milestones: [
      item("m12_game", "会玩拍手游戏", "Plays games like pat-a-cake", "cdc"),
      item("m12_wave", "挥手再见", "Waves bye-bye", "cdc"),
      item("m12_mama", "叫「爸爸」「妈妈」或其他专门称呼", "Calls a parent \"mama\", \"dada\" or another special name", "cdc"),
      item("m12_no", "听懂「不」", "Understands \"no\"", "cdc"),
      item("m12_cruise", "扶着站起来，扶家具走", "Pulls up to stand and walks holding furniture", "cdc"),
      item("m12_pincer", "用拇指和食指捏起小东西", "Picks things up between thumb and pointer finger", "cdc"),
    ],
    activities: [
      item("cup", "用杯子喝水，逐步减少奶瓶", "Drink from a cup; wean off the bottle step by step", "common"),
      item("read_together", "每天亲子共读", "Read together every day", "common"),
      item("walk_outside", "多在户外安全的地方走路", "Walk outdoors in safe places", "common"),
      item("body_parts", "指认身体部位和日常物品", "Point to body parts and everyday things", "common"),
    ],
    notes: [item("motor_window_walk", "独走在约 8–18 个月之间都在正常范围（WHO 数据 8.2–17.6 个月）", "Walking alone between about 8 and 18 months is normal (WHO: 8.2–17.6 months)", "who")],
    warnings: [
      item("w12_name", "呼唤名字无反应", "Does not respond to their name", "nhc"),
      item("w12_wave", "不会模仿「再见」或「欢迎」动作", "Does not copy waving bye-bye or clapping", "nhc"),
      item("w12_pincer", "不会用拇指和食指对捏小物品", "Cannot pinch small objects between thumb and finger", "nhc"),
      item("w12_stand", "不会扶物站立", "Cannot stand while holding on", "nhc"),
    ],
  },
  {
    id: "m15",
    from: 15,
    to: 18,
    title: { "zh-CN": "15 个月", en: "15 months" },
    milestones: [
      item("m15_steps", "能自己走几步", "Takes a few steps on their own", "cdc"),
      item("m15_words", "除了爸爸妈妈，会说 1–2 个词", "Tries to say one or two words besides \"mama\" or \"dada\"", "cdc"),
      item("m15_point", "用手指指着要东西或求助", "Points to ask for something or to get help", "cdc"),
      item("m15_stack", "能叠起两块积木", "Stacks at least two small objects", "cdc"),
      item("m15_finger_feed", "用手指自己吃东西", "Uses fingers to feed themselves some food", "cdc"),
    ],
    activities: [
      NO_SCREENS,
      item("expand_words", "把单词扩成短句：「狗」→「对，大狗在跑」", "Expand single words into short sentences: \"Dog\" → \"Yes, a big dog is running\"", "common"),
      item("spoon", "自己用勺子吃饭，允许弄脏", "Let them use a spoon, mess and all", "common"),
      item("scribble", "涂鸦（粗蜡笔）、堆积木", "Scribble with chunky crayons; stack blocks", "common"),
    ],
    notes: [],
    warnings: [],
  },
  {
    id: "m18",
    from: 18,
    to: 24,
    title: { "zh-CN": "18 个月", en: "18 months" },
    milestones: [
      item("m18_walk", "不用扶就能走", "Walks without holding on", "cdc"),
      item("m18_words", "除了爸爸妈妈，会说 3 个以上的词", "Tries to say three or more words besides \"mama\" or \"dada\"", "cdc"),
      item("m18_follow", "不用手势也能听懂一步指令", "Follows one-step directions without gestures", "cdc"),
      item("m18_show", "用手指指给你看有趣的东西", "Points to show you something interesting", "cdc"),
      item("m18_spoon", "会涂鸦，尝试用勺子", "Scribbles and tries to use a spoon", "cdc"),
    ],
    activities: [
      NO_SCREENS,
      item("chores", "参与简单家务：收玩具、扔尿布", "Help with simple chores: tidy toys, bin the diaper", "common"),
      item("pretend", "假装游戏：给娃娃喂饭、打电话", "Pretend play: feed a doll, make a phone call", "common"),
      item("choices", "提供二选一：「要香蕉还是苹果？」", "Offer two choices: \"Banana or apple?\"", "common"),
    ],
    notes: [item("autism_screen", "AAP 建议 18 和 24 个月各做一次自闭症筛查", "AAP recommends autism screening at 18 and 24 months", "aap")],
    warnings: [
      item("w18_mama", "不会有意识叫「爸爸」或「妈妈」", "Does not say \"mama\" or \"dada\" with meaning", "nhc"),
      item("w18_point", "不会按要求指人或物", "Does not point to people or things when asked", "nhc"),
      item("w18_eyes", "与人无目光交流", "No eye contact", "nhc"),
      item("w18_walk", "不会独走", "Cannot walk alone", "nhc"),
    ],
  },
  {
    id: "m24",
    from: 24,
    to: null,
    title: { "zh-CN": "24 个月", en: "24 months" },
    milestones: [
      item("m24_two_words", "会把两个词连起来说（「还要奶」）", "Says at least two words together (\"More milk\")", "cdc"),
      item("m24_book", "问到时能指出绘本里的东西", "Points to things in a book when asked", "cdc"),
      item("m24_body", "能指出至少两个身体部位", "Points to at least two body parts", "cdc"),
      item("m24_run", "会跑、会踢球", "Runs and kicks a ball", "cdc"),
      item("m24_spoon", "用勺子吃饭", "Eats with a spoon", "cdc"),
    ],
    activities: [
      item("screens_2y", "满 2 岁后屏幕每天累计不超过 1 小时、每次不超过 20 分钟", "After age 2: screens at most 1 hour a day, 20 minutes at a time", "nhc"),
      item("open_questions", "多问开放式问题：「小猫在干什么？」", "Ask open questions: \"What is the cat doing?\"", "common"),
      item("self_care", "自己穿脱简单衣物、洗手", "Dress, undress and wash hands themselves", "common"),
      item("peers", "和同龄小朋友一起玩", "Play with other children their age", "common"),
    ],
    notes: [],
    warnings: [
      item("w24_names", "不会说 3 个物品的名称", "Cannot name 3 objects", "nhc"),
      item("w24_tasks", "不会按吩咐做简单的事情", "Does not follow simple instructions", "nhc"),
      item("w24_spoon", "不会用勺吃饭", "Cannot eat with a spoon", "nhc"),
      item("w24_stairs", "不会扶栏上楼梯或台阶", "Cannot climb stairs holding a rail", "nhc"),
    ],
  },
];

export function bandFor(months: number): AgeBand {
  return AGE_BANDS.find((b) => months >= b.from && (b.to === null || months < b.to)) ?? AGE_BANDS.at(-1)!;
}
