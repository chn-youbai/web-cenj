import type { DishItem, PersonItem, TakeoutShop } from "./types";

export const DEFAULT_SHAXIAN_SHOP_ID = "shop-shaxian";
export const DEFAULT_MODAO_SHOP_ID = "shop-modao";
export const DEFAULT_1991_SHOP_ID = "shop-1991";
export const FREE_SHOP_ID = "shop-free";

export const CATEGORIES = [
  "全部",
  "特色小吃",
  "滋补炖品",
  "营养汤馄饨",
  "营养汤面/粉",
  "营养套餐饭",
  "盖浇饭",
  "卤味系列",
  "现炒热卖",
] as const;

export const WEEKDAYS = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
] as const;

export const DEFAULT_MENU: DishItem[] = [
  // 1. 特色小吃
  { id: "tx-1", name: "鲜肉蒸饺", category: "特色小吃", specs: [{ name: "标配", price: 5 }] },
  {
    id: "tx-2",
    name: "葱油拌面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "葱油拌面", price: 5 },
      { name: "葱油拌米粉", price: 5 },
      { name: "葱油拌粿条", price: 5 },
    ],
  },
  {
    id: "tx-3",
    name: "飘香拌面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "飘香拌面", price: 5 },
      { name: "飘香拌米粉", price: 5 },
      { name: "飘香拌粿条", price: 5 },
    ],
  },
  {
    id: "tx-4",
    name: "香脆汤馄饨",
    category: "特色小吃",
    specs: [
      { name: "小份", price: 8 },
      { name: "中份", price: 10 },
      { name: "大份", price: 12 },
      { name: "豪华份", price: 15 },
    ],
  },
  {
    id: "tx-5",
    name: "拌馄饨",
    category: "特色小吃",
    specs: [
      { name: "小份", price: 8 },
      { name: "中份", price: 10 },
      { name: "大份", price: 12 },
      { name: "豪华份", price: 15 },
    ],
  },
  {
    id: "tx-6",
    name: "馄饨汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "馄饨汤面", price: 10 },
      { name: "馄饨汤米粉", price: 10 },
      { name: "馄饨汤粿条", price: 10 },
    ],
  },
  {
    id: "tx-7",
    name: "馄饨拌面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "馄饨拌面", price: 10 },
      { name: "馄饨拌米粉", price: 10 },
      { name: "馄饨拌粿条", price: 10 },
    ],
  },
  { id: "tx-8", name: "炸馄饨", category: "特色小吃", specs: [{ name: "标配", price: 10 }] },
  { id: "tx-9", name: "炸饺", category: "特色小吃", specs: [{ name: "标配", price: 8 }] },
  {
    id: "tx-10",
    name: "酸菜肉丝汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "汤面", price: 10 },
      { name: "汤米粉", price: 10 },
      { name: "汤粿条", price: 10 },
    ],
  },
  {
    id: "tx-11",
    name: "青菜肉丝汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "汤面", price: 10 },
      { name: "汤米粉", price: 10 },
      { name: "汤粿条", price: 10 },
    ],
  },
  { id: "tx-12", name: "螺蛳粉", category: "特色小吃", specs: [{ name: "标配", price: 11 }] },
  { id: "tx-13", name: "酸辣粉", category: "特色小吃", specs: [{ name: "标配", price: 11 }] },
  {
    id: "tx-14",
    name: "酸辣面/米粉/粿条/馄饨",
    category: "特色小吃",
    specs: [
      { name: "酸辣面", price: 11 },
      { name: "酸辣米粉", price: 11 },
      { name: "酸辣粿条", price: 11 },
      { name: "酸辣馄饨", price: 11 },
    ],
  },
  {
    id: "tx-15",
    name: "鸡蛋面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "鸡蛋面", price: 8 },
      { name: "鸡蛋米粉", price: 8 },
      { name: "鸡蛋粿条", price: 8 },
    ],
  },
  {
    id: "tx-16",
    name: "红烧炸酱拌面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "拌面小份", price: 10 },
      { name: "拌面大份", price: 12 },
      { name: "拌粉小份", price: 10 },
      { name: "拌粉大份", price: 12 },
      { name: "拌粿条小份", price: 10 },
      { name: "拌粿条大份", price: 12 },
    ],
  },
  {
    id: "tx-17",
    name: "红烧炸酱汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "汤面小份", price: 10 },
      { name: "汤面大份", price: 12 },
      { name: "汤粉小份", price: 10 },
      { name: "汤粉大份", price: 12 },
      { name: "汤粿条小份", price: 10 },
      { name: "汤粿条大份", price: 12 },
    ],
  },
  {
    id: "tx-18",
    name: "老北京炸酱面/粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "炸酱面", price: 13 },
      { name: "炸酱米粉", price: 13 },
      { name: "炸酱粿条", price: 13 },
      { name: "桂林米粉", price: 13 },
    ],
  },
  {
    id: "tx-19",
    name: "牛腩拌面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "牛腩拌面", price: 15 },
      { name: "牛腩拌米粉", price: 15 },
      { name: "牛腩拌粿条", price: 15 },
      { name: "桂林米粉", price: 15 },
    ],
  },
  {
    id: "tx-20",
    name: "牛腩汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "牛腩汤面", price: 15 },
      { name: "牛腩汤米粉", price: 15 },
      { name: "牛腩汤粿条", price: 15 },
      { name: "桂林米粉", price: 15 },
    ],
  },
  {
    id: "tx-21",
    name: "青菜汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "小份(6元)", price: 6 },
      { name: "加量大份(8元)", price: 8 },
    ],
  },
  {
    id: "tx-22",
    name: "酸菜汤面/米粉/粿条",
    category: "特色小吃",
    specs: [
      { name: "小份(6元)", price: 6 },
      { name: "加量大份(8元)", price: 8 },
    ],
  },
  {
    id: "tx-23",
    name: "现蒸小笼包",
    category: "特色小吃",
    specs: [{ name: "标配一笼", price: 8 }],
  },

  // 2. 滋补炖品
  { id: "dp-1", name: "虫草花排骨汤", category: "滋补炖品", specs: [{ name: "原盅", price: 9 }] },
  { id: "dp-2", name: "茶树菇猪肚汤", category: "滋补炖品", specs: [{ name: "原盅", price: 9 }] },
  { id: "dp-3", name: "花旗参乌鸡汤", category: "滋补炖品", specs: [{ name: "原盅", price: 9 }] },
  { id: "dp-4", name: "花旗参鸽子汤", category: "滋补炖品", specs: [{ name: "原盅", price: 12 }] },

  // 3. 营养汤馄饨
  { id: "th-1", name: "排骨汤馄饨", category: "营养汤馄饨", specs: [{ name: "标配", price: 15 }] },
  { id: "th-2", name: "乌鸡汤馄饨", category: "营养汤馄饨", specs: [{ name: "标配", price: 15 }] },
  { id: "th-3", name: "猪肚汤馄饨", category: "营养汤馄饨", specs: [{ name: "标配", price: 15 }] },
  { id: "th-4", name: "鸽子汤馄饨", category: "营养汤馄饨", specs: [{ name: "标配", price: 20 }] },

  // 4. 营养汤面/粉
  {
    id: "tm-1",
    name: "排骨汤面/粿条/米粉",
    category: "营养汤面/粉",
    specs: [
      { name: "排骨汤面", price: 13 },
      { name: "排骨汤米粉", price: 13 },
      { name: "排骨汤粿条", price: 13 },
    ],
  },
  {
    id: "tm-2",
    name: "乌鸡汤面/粿条/米粉",
    category: "营养汤面/粉",
    specs: [
      { name: "乌鸡汤面", price: 14 },
      { name: "乌鸡汤米粉", price: 14 },
      { name: "乌鸡汤粿条", price: 14 },
    ],
  },
  {
    id: "tm-3",
    name: "猪肚汤面/粿条/米粉",
    category: "营养汤面/粉",
    specs: [
      { name: "猪肚汤面", price: 14 },
      { name: "猪肚汤米粉", price: 14 },
      { name: "猪肚汤粿条", price: 14 },
    ],
  },
  {
    id: "tm-4",
    name: "鸽子汤面/粿条/米粉",
    category: "营养汤面/粉",
    specs: [
      { name: "鸽子汤面", price: 18 },
      { name: "鸽子汤米粉", price: 18 },
      { name: "鸽子汤粿条", price: 18 },
    ],
  },

  // 5. 营养套餐饭
  { id: "tc-1", name: "荷包蛋饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 13 }] },
  { id: "tc-2", name: "酸菜肉丝饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 15 }] },
  { id: "tc-3", name: "鸡腿饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 15 }] },
  { id: "tc-4", name: "鸭腿饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 16 }] },
  { id: "tc-5", name: "红烧牛腩饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 20 }] },
  { id: "tc-6", name: "排骨汤饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 16 }] },
  { id: "tc-7", name: "乌鸡汤饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 16 }] },
  { id: "tc-8", name: "猪肚汤饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 16 }] },
  { id: "tc-9", name: "鸽子汤饭", category: "营养套餐饭", specs: [{ name: "套餐", price: 20 }] },

  // 6. 卤味系列
  { id: "lw-1", name: "豆干", category: "卤味系列", specs: [{ name: "1块", price: 1 }] },
  { id: "lw-2", name: "茶叶蛋", category: "卤味系列", specs: [{ name: "1个", price: 2 }] },
  { id: "lw-3", name: "香肠", category: "卤味系列", specs: [{ name: "1根", price: 2 }] },
  { id: "lw-4", name: "荷包蛋", category: "卤味系列", specs: [{ name: "1个", price: 3 }] },
  { id: "lw-5", name: "鸡腿", category: "卤味系列", specs: [{ name: "1只", price: 8 }] },
  { id: "lw-6", name: "鸭腿", category: "卤味系列", specs: [{ name: "1只", price: 9 }] },
  { id: "lw-7", name: "生馄饨 (斤)", category: "卤味系列", specs: [{ name: "1斤", price: 30 }] },
  { id: "lw-8", name: "生水饺 (斤)", category: "卤味系列", specs: [{ name: "1斤", price: 18 }] },

  // 7. 现炒热卖
  {
    id: "xc-1",
    name: "鸡蛋炒米粉",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-2",
    name: "鸡蛋桂林米粉",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-3",
    name: "鸡蛋炒饭",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-4",
    name: "鸡蛋炒面",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-5",
    name: "鸡蛋炒粿条",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-6",
    name: "扬州炒饭",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  {
    id: "xc-7",
    name: "紫菜炒饭",
    category: "现炒热卖",
    specs: [
      { name: "标配 (10元)", price: 10 },
      { name: "加料 (12元)", price: 12 },
      { name: "豪华/大份 (15元)", price: 15 },
    ],
  },
  // 8. 盖浇饭
  {
    id: "gf-1",
    name: "西红柿炒鸡蛋盖浇饭",
    category: "盖浇饭",
    specs: [{ name: "标配", price: 13 }],
  },
  {
    id: "gf-2",
    name: "青椒炒鸡蛋盖浇饭",
    category: "盖浇饭",
    specs: [{ name: "标配", price: 13 }],
  },
  { id: "gf-3", name: "鱼香肉丝盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 16 }] },
  { id: "gf-4", name: "腐竹烧肉盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 16 }] },
  { id: "gf-5", name: "十香大排盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 16 }] },
  {
    id: "gf-6",
    name: "青椒回锅肉盖浇饭",
    category: "盖浇饭",
    specs: [{ name: "标配", price: 17 }],
  },
  { id: "gf-7", name: "黑椒牛肉盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 18 }] },
  { id: "gf-8", name: "啤酒鸭盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 18 }] },
  { id: "gf-9", name: "红烧牛肉盖浇饭", category: "盖浇饭", specs: [{ name: "标配", price: 18 }] },
];

export function mergeMissingGaijiaoFan(menu: DishItem[]): DishItem[] {
  if (menu.some((d) => d.category === "盖浇饭")) return menu;
  const gaijiaoDishes = DEFAULT_MENU.filter((d) => d.category === "盖浇饭");
  return [...menu, ...gaijiaoDishes];
}

export const DEFAULT_PEOPLE: PersonItem[] = [
  { id: "p-1", name: "自己", isSelf: true },
  { id: "p-2", name: "张三" },
  { id: "p-3", name: "李四" },
  { id: "p-4", name: "王五" },
];

export function cloneDishes(dishes: DishItem[]): DishItem[] {
  return dishes.map((d) => ({
    ...d,
    specs: d.specs.map((s) => ({ ...s })),
  }));
}

export function createDefaultShaxianShop(existingDishes?: DishItem[]): TakeoutShop {
  const dishes =
    existingDishes && existingDishes.length > 0
      ? mergeMissingGaijiaoFan(cloneDishes(existingDishes))
      : cloneDishes(DEFAULT_MENU);
  const categorySet = new Set<string>(CATEGORIES.filter((c) => c !== "全部"));
  for (const dish of dishes) {
    if (dish.category) categorySet.add(dish.category);
  }
  return {
    id: DEFAULT_SHAXIAN_SHOP_ID,
    name: "沙县小吃",
    note: "订餐电话 13286407602 · 满 25 元免费送餐",
    categories: Array.from(categorySet),
    dishes,
  };
}

export function createDefaultModaoShop(): TakeoutShop {
  const dishes: DishItem[] = [
    // 1. 招牌组合
    {
      id: "md-1",
      name: "经典腊汁组合",
      category: "招牌组合",
      specs: [{ name: "腊汁肉夹馍 + 冰峰汽水", price: 12.9 }],
      pinned: true,
    },
    {
      id: "md-2",
      name: "板烧鸡腿组合",
      category: "招牌组合",
      specs: [{ name: "板烧鸡腿肉夹馍 + 冰峰汽水", price: 12.9 }],
      pinned: true,
    },
    {
      id: "md-3",
      name: "小龙虾卤肉夹馍组合",
      category: "招牌组合",
      specs: [{ name: "小龙虾卤肉夹馍 + 冰峰汽水", price: 19.9 }],
    },

    // 2. 招牌肉夹馍
    {
      id: "md-4",
      name: "经典腊汁肉夹馍",
      category: "招牌肉夹馍",
      specs: [
        { name: "标准", price: 9 },
        { name: "加量", price: 12 },
      ],
      pinned: true,
    },
    {
      id: "md-5",
      name: "板烧鸡腿肉夹馍",
      category: "招牌肉夹馍",
      specs: [
        { name: "标准", price: 9 },
        { name: "加量", price: 15 },
      ],
      pinned: true,
    },
    {
      id: "md-6",
      name: "千岛酱烧肉夹馍",
      category: "招牌肉夹馍",
      specs: [{ name: "标准", price: 10 }],
    },
    {
      id: "md-7",
      name: "酱香牛腩肉夹馍",
      category: "招牌肉夹馍",
      specs: [
        { name: "标准", price: 13 },
        { name: "加量", price: 23 },
      ],
    },
    {
      id: "md-8",
      name: "小龙虾卤肉夹馍",
      category: "招牌肉夹馍",
      specs: [{ name: "标准", price: 16 }],
    },

    // 3. 风味饮料
    {
      id: "md-9",
      name: "冰峰汽水",
      category: "风味饮料",
      specs: [{ name: "330ml (冷)", price: 5 }],
    },
    {
      id: "md-10",
      name: "生椰马蹄冻",
      category: "风味饮料",
      specs: [
        { name: "380ml (冷)", price: 6 },
        { name: "550ml (冷)", price: 8 },
      ],
    },
    {
      id: "md-11",
      name: "玉米汁",
      category: "风味饮料",
      specs: [{ name: "380ml (热)", price: 6 }],
    },
    {
      id: "md-12",
      name: "醇香豆浆",
      category: "风味饮料",
      specs: [{ name: "380ml (热)", price: 5 }],
    },

    // 4. 经典搭配
    {
      id: "md-13",
      name: "油泼辣子粉皮",
      category: "经典搭配",
      specs: [{ name: "标准", price: 9 }],
    },
    {
      id: "md-14",
      name: "卤粉（原味）",
      category: "经典搭配",
      specs: [{ name: "标准", price: 12 }],
    },
    {
      id: "md-15",
      name: "香辣卤粉（微辣）",
      category: "经典搭配",
      specs: [{ name: "标准", price: 12 }],
    },
    {
      id: "md-16",
      name: "三秦套餐",
      category: "经典搭配",
      specs: [
        { name: "腊汁馍+油泼辣子粉皮+汽水", price: 21.8 },
        { name: "板烧馍+油泼辣子粉皮+汽水", price: 21.8 },
      ],
    },
  ];

  return {
    id: DEFAULT_MODAO_SHOP_ID,
    name: "馍到 · 脆皮肉夹馍",
    note: "招牌肉夹馍 · 冰峰汽水 · 三秦套餐",
    categories: ["招牌组合", "招牌肉夹馍", "风味饮料", "经典搭配"],
    dishes,
  };
}

export function createDefault1991Shop(): TakeoutShop {
  const dishes: DishItem[] = [
    // 1. 招牌炸鸡
    {
      id: "kc-1",
      name: "双拼无骨炸鸡",
      category: "招牌炸鸡",
      specs: [
        { name: "8大块+4年糕", price: 16 },
        { name: "16大块", price: 26 },
      ],
      pinned: true,
    },
    {
      id: "kc-2",
      name: "雪花芝士鸡翅餐",
      category: "招牌炸鸡",
      specs: [
        { name: "2翅中+2翅根", price: 21 },
        { name: "4翅中+4翅根", price: 35 },
      ],
      pinned: true,
    },
    {
      id: "kc-3",
      name: "双拼翅中翅根套餐",
      category: "招牌炸鸡",
      specs: [
        { name: "2翅中+2翅根", price: 18 },
        { name: "4翅中+4翅根", price: 32 },
      ],
    },
    {
      id: "kc-4",
      name: "双拼炸鸡年糕套餐",
      category: "招牌炸鸡",
      specs: [{ name: "12块无骨肉+10条年糕条", price: 25 }],
    },
    {
      id: "kc-5",
      name: "酥脆爆汁脆皮炸鸡",
      category: "招牌炸鸡",
      specs: [{ name: "整只 (+1元小可乐)", price: 23 }],
      pinned: true,
    },
    {
      id: "kc-6",
      name: "鲜辣蜜汁手扒鸡",
      category: "招牌炸鸡",
      specs: [{ name: "整只 (+1元小可乐)", price: 23 }],
    },
    {
      id: "kc-7",
      name: "奥尔良焦香烤鸡",
      category: "招牌炸鸡",
      specs: [{ name: "整只 (+1元小可乐)", price: 23 }],
    },
    {
      id: "kc-8",
      name: "酥脆半边鸡",
      category: "招牌炸鸡",
      specs: [{ name: "半只 (+1元小可乐)", price: 13 }],
    },

    // 2. 汉堡与卷
    {
      id: "kc-9",
      name: "香辣鸡腿堡",
      category: "汉堡与卷",
      specs: [{ name: "单堡 (买2送1)", price: 9 }],
      pinned: true,
    },
    {
      id: "kc-10",
      name: "劲脆双鸡堡",
      category: "汉堡与卷",
      specs: [{ name: "微辣", price: 9 }],
    },
    {
      id: "kc-11",
      name: "新奥尔良鸡扒堡",
      category: "汉堡与卷",
      specs: [{ name: "单堡", price: 10 }],
    },
    {
      id: "kc-12",
      name: "原味香鸡堡",
      category: "汉堡与卷",
      specs: [{ name: "单堡 (买2送1)", price: 9 }],
    },
    {
      id: "kc-13",
      name: "双层牛牛堡",
      category: "汉堡与卷",
      specs: [
        { name: "单层", price: 8 },
        { name: "双层", price: 10 },
      ],
    },
    {
      id: "kc-14",
      name: "鲜脆虾排堡",
      category: "汉堡与卷",
      specs: [{ name: "不辣", price: 10 }],
    },
    {
      id: "kc-15",
      name: "新奥尔良烤卷",
      category: "汉堡与卷",
      specs: [{ name: "单卷", price: 10 }],
    },
    {
      id: "kc-16",
      name: "墨西哥鸡肉卷",
      category: "汉堡与卷",
      specs: [{ name: "微辣", price: 8 }],
    },

    // 3. 小吃炸物
    {
      id: "kc-17",
      name: "酥脆爆汁全翅",
      category: "小吃炸物",
      specs: [{ name: "不辣", price: 7 }],
    },
    {
      id: "kc-18",
      name: "香辣鸡翅",
      category: "小吃炸物",
      specs: [{ name: "2块", price: 8 }],
    },
    {
      id: "kc-19",
      name: "香辣鸡翅中",
      category: "小吃炸物",
      specs: [{ name: "2块", price: 9 }],
    },
    {
      id: "kc-20",
      name: "新奥尔良烤翅",
      category: "小吃炸物",
      specs: [{ name: "2块", price: 8 }],
    },
    {
      id: "kc-21",
      name: "手撕大鸡排",
      category: "小吃炸物",
      specs: [{ name: "微辣", price: 12 }],
    },
    {
      id: "kc-22",
      name: "咔滋脆鸡排",
      category: "小吃炸物",
      specs: [{ name: "不辣", price: 7 }],
    },
    {
      id: "kc-23",
      name: "黄金粗薯条",
      category: "小吃炸物",
      specs: [{ name: "120g", price: 6 }],
    },
    {
      id: "kc-24",
      name: "黄金鸡块",
      category: "小吃炸物",
      specs: [{ name: "5块", price: 6 }],
    },
    {
      id: "kc-25",
      name: "盐酥鸡米花",
      category: "小吃炸物",
      specs: [{ name: "120g", price: 7 }],
    },
    {
      id: "kc-26",
      name: "无骨辣子鸡块",
      category: "小吃炸物",
      specs: [{ name: "中辣", price: 9 }],
    },
    {
      id: "kc-27",
      name: "拉丝芝士球",
      category: "小吃炸物",
      specs: [{ name: "5个", price: 9 }],
    },
    {
      id: "kc-28",
      name: "芝士脆脆薯",
      category: "小吃炸物",
      specs: [{ name: "120g", price: 9 }],
    },
    {
      id: "kc-29",
      name: "韩式炸年糕条",
      category: "小吃炸物",
      specs: [{ name: "12条", price: 6 }],
    },
    {
      id: "kc-30",
      name: "火山石黑椒烤肠",
      category: "小吃炸物",
      specs: [
        { name: "1根", price: 5 },
        { name: "2根", price: 8 },
      ],
    },
    {
      id: "kc-31",
      name: "菠萝派/香芋派",
      category: "小吃炸物",
      specs: [
        { name: "菠萝派 (1个)", price: 5 },
        { name: "香芋派 (1个)", price: 5 },
      ],
    },
    {
      id: "kc-32",
      name: "香芋地瓜丸",
      category: "小吃炸物",
      specs: [{ name: "5颗", price: 5 }],
    },

    // 4. 组合套餐
    {
      id: "kc-33",
      name: "鸡享三堡",
      category: "组合套餐",
      specs: [{ name: "香辣鸡腿堡×3", price: 18 }],
    },
    {
      id: "kc-34",
      name: "劲爆2件套",
      category: "组合套餐",
      specs: [{ name: "劲脆双鸡堡+鸡肉卷", price: 13 }],
    },
    {
      id: "kc-35",
      name: "奥尔良2件套",
      category: "组合套餐",
      specs: [{ name: "奥尔良鸡扒堡+奥尔良烤卷", price: 16 }],
    },
    {
      id: "kc-36",
      name: "经典3件套",
      category: "组合套餐",
      specs: [{ name: "经典鸡腿堡+粗薯条120g+可乐小瓶", price: 15 }],
      pinned: true,
    },
    {
      id: "kc-37",
      name: "汉堡鸡翅餐",
      category: "组合套餐",
      specs: [{ name: "经典鸡腿堡+炸鸡对翅+可乐小瓶", price: 16 }],
    },
    {
      id: "kc-38",
      name: "工作套餐",
      category: "组合套餐",
      specs: [{ name: "香辣鸡腿堡+鸡肉卷+可乐听罐", price: 18 }],
    },
    {
      id: "kc-39",
      name: "半鸡套餐",
      category: "组合套餐",
      specs: [{ name: "脆皮半边鸡+香辣鸡腿堡+可乐听罐", price: 20 }],
    },
    {
      id: "kc-40",
      name: "儿童套餐A",
      category: "组合套餐",
      specs: [{ name: "无骨鸡柳×3+黄金鸡块+粗薯条120g", price: 17 }],
    },
    {
      id: "kc-41",
      name: "儿童套餐B",
      category: "组合套餐",
      specs: [{ name: "奥尔良烤翅+盐酥鸡100g+粗薯条120g", price: 18 }],
    },
    {
      id: "kc-42",
      name: "五样小吃盒",
      category: "组合套餐",
      specs: [{ name: "奥尔良鸡块+地瓜丸+黄金鸡块+鸡排条+粗薯条120g", price: 26 }],
    },
    {
      id: "kc-43",
      name: "情侣套餐",
      category: "组合套餐",
      specs: [{ name: "双拼韩式+10小块无骨炸鸡+鸡肉卷×2+薯条120g+可乐听罐×2", price: 37 }],
    },
    {
      id: "kc-44",
      name: "新朋友套餐",
      category: "组合套餐",
      specs: [{ name: "奥尔良鸡扒堡×2+黄金鸡块+奥尔良鸡块+薯条120g+可乐小瓶×2", price: 37 }],
    },
    {
      id: "kc-45",
      name: "朋友套餐",
      category: "组合套餐",
      specs: [{ name: "经典鸡腿堡×2+香辣鸡翅+黄金鸡块+薯条120g+可乐听罐×2", price: 37 }],
    },
    {
      id: "kc-46",
      name: "开心三人套餐",
      category: "组合套餐",
      specs: [
        { name: "任选全鸡1只+经典鸡腿堡×2+鸡肉卷+地瓜丸+黄金鸡块+薯条120g+可乐听罐×3", price: 59 },
      ],
    },
    {
      id: "kc-47",
      name: "全家欢套餐",
      category: "组合套餐",
      specs: [
        {
          name: "双拼韩式+10大块无骨炸鸡+劲脆双鸡堡×2+奥尔良烤卷×2+盐酥鸡米花120g+薯条120g+可乐听罐×4",
          price: 76,
        },
      ],
    },
    {
      id: "kc-48",
      name: "韩式单人餐",
      category: "组合套餐",
      specs: [{ name: "10小块无骨炸鸡+8年糕条+3地瓜丸", price: 18 }],
    },
    {
      id: "kc-49",
      name: "芝士炸鸡餐",
      category: "组合套餐",
      specs: [{ name: "5小块无骨炸鸡+1翅中1翅根+8年糕条", price: 18 }],
    },
    {
      id: "kc-50",
      name: "四合一小吃桶",
      category: "组合套餐",
      specs: [{ name: "香辣小鸡腿2+无骨鸡柳+薯条120g+鸡米花120g", price: 18 }],
    },
    {
      id: "kc-51",
      name: "十翅自选一桶",
      category: "组合套餐",
      specs: [{ name: "任选香辣鸡翅+奥尔良烤翅+蜜汁烤翅", price: 32 }],
    },
    {
      id: "kc-52",
      name: "牛牛4件套餐",
      category: "组合套餐",
      specs: [{ name: "双层牛牛堡+黑椒烤肠×2+薯条120g", price: 19 }],
    },
    {
      id: "kc-53",
      name: "超鸡4件套餐",
      category: "组合套餐",
      specs: [{ name: "劲脆双鸡堡+鸡肉卷+半块鸡排+奥尔良鸡块", price: 25 }],
    },
    {
      id: "kc-54",
      name: "奥给力3件套",
      category: "组合套餐",
      specs: [{ name: "奥尔良鸡扒堡+奥尔良烤卷+奥尔良香骨鸡", price: 21 }],
    },
    {
      id: "kc-55",
      name: "劲爆6件套",
      category: "组合套餐",
      specs: [{ name: "劲脆双鸡堡+鸡肉卷+鸡块3+地瓜丸3+香辣小鸡腿+小可乐", price: 20 }],
    },

    // 5. 饮品与特价
    {
      id: "kc-56",
      name: "可乐/七喜/芬达（小瓶）",
      category: "饮品与特价",
      specs: [{ name: "小瓶", price: 2 }],
    },
    {
      id: "kc-57",
      name: "可乐/七喜/芬达（听罐）",
      category: "饮品与特价",
      specs: [{ name: "听罐", price: 3 }],
    },
    {
      id: "kc-58",
      name: "冰红茶",
      category: "饮品与特价",
      specs: [{ name: "小瓶300ml", price: 2 }],
    },
    {
      id: "kc-59",
      name: "豆逗口味酸奶",
      category: "饮品与特价",
      specs: [{ name: "标配", price: 2 }],
    },
    {
      id: "kc-60",
      name: "逢周一 · 叫只全鸡",
      category: "饮品与特价",
      specs: [{ name: "任选全鸡", price: 19 }],
    },
    {
      id: "kc-61",
      name: "逢周二 · 香辣小鸡腿",
      category: "饮品与特价",
      specs: [{ name: "共4只", price: 9.9 }],
    },
    {
      id: "kc-62",
      name: "逢周五 · 酥脆炸全翅",
      category: "饮品与特价",
      specs: [{ name: "共2只", price: 12 }],
    },
    {
      id: "kc-63",
      name: "逢周末 · 脆皮半边鸡",
      category: "饮品与特价",
      specs: [{ name: "半只", price: 9.99 }],
    },
    {
      id: "kc-64",
      name: "汉堡餐3件（天天特价）",
      category: "饮品与特价",
      specs: [{ name: "劲脆双鸡堡+鸡块3块+小可乐", price: 9.99 }],
    },
    {
      id: "kc-65",
      name: "肉卷餐3件（天天特价）",
      category: "饮品与特价",
      specs: [{ name: "墨西哥鸡肉卷+地瓜丸3个+小可乐", price: 9.99 }],
    },
  ];

  return {
    id: DEFAULT_1991_SHOP_ID,
    name: "1991 韩式炸鸡",
    note: "酱粉口味：人气甜辣酱、蜂蜜芥末酱、清新番茄酱、琥珀甜辣酱、奶香芝士酱、蛋黄芝士酱、雪花芝士粉、咖喱芝士粉、樱花甘梅粉、香辣孜然粉、西域孜然粉；饮品有常温/冷饮可选（点餐请在备注栏注明）",
    categories: ["招牌炸鸡", "汉堡与卷", "小吃炸物", "组合套餐", "饮品与特价"],
    dishes,
  };
}

export function createDefaultShops(existingShaxianDishes?: DishItem[]): TakeoutShop[] {
  return [
    createDefaultShaxianShop(existingShaxianDishes),
    createDefaultModaoShop(),
    createDefault1991Shop(),
  ];
}

export function inferMealLabel(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 10) return "早餐";
  if (hour < 14) return "午餐";
  if (hour < 17) return "下午茶";
  if (hour < 21) return "晚餐";
  return "夜宵";
}

export function getWeekdayString(dateStr: string): string {
  if (!dateStr) return "";
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return WEEKDAYS[d.getDay()] ?? "";
}

export function getTodayDateString(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getCurrentYearMonth(now: Date = new Date()): string {
  return getTodayDateString(now).slice(0, 7);
}
