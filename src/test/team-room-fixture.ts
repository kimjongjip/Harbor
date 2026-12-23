import express from "express";
import type { AddressInfo } from "node:net";
import {
  defaultTeamLimits,
  teamAway,
  type Team,
  type TeamChanges,
  type TeamCodeChange,
  type TeamEvent,
  type TeamMember,
  type TeamOpinion,
  type TeamStep,
  type TeamTaken,
  type TeamTask,
  type TeamTurn,
} from "../shared/team";

/** A made-up team that has worked on the search of a shop for some hours, and
 * a small server that answers for it like Harbor does. */

const minute = 60_000;
type Plain<T> = Omit<T, "seq">;

const people: [
  string,
  string,
  TeamMember["role"],
  string,
  string,
  string,
  number,
  TeamMember["provider"],
][] = [
  [
    "m1",
    "가온",
    "leader",
    "전체 계획",
    "목표를 할 일로 나누고, 다투는 의견을 정하고, 끝낼 때를 판단합니다.",
    "cat",
    0,
    "claude",
  ],
  [
    "m2",
    "나래",
    "researcher",
    "검색 방법 조사",
    "작은 쇼핑몰에 맞는 검색 방법을 문서와 소스에서 찾습니다.",
    "fox",
    0,
    "codex",
  ],
  [
    "m3",
    "다솔",
    "critic",
    "틀린 곳 찾기",
    "나온 숫자를 다시 계산하고, 빠진 경우를 찾습니다.",
    "penguin",
    0,
    "codex",
  ],
  [
    "m4",
    "라온",
    "maker",
    "색인 만들기",
    "상품이 바뀔 때마다 검색 색인을 고치는 부분을 만듭니다.",
    "dog",
    0,
    "claude",
  ],
  [
    "m5",
    "마루",
    "maker",
    "검색 API",
    "화면이 부르는 검색 API를 새 색인 위에 다시 만듭니다.",
    "robot",
    0,
    "codex",
  ],
  ["m6", "바다", "maker", "검색 화면", "검색창과 결과 화면을 고칩니다.", "frog", 0, "claude"],
  [
    "m7",
    "새벽",
    "experimenter",
    "속도 재기",
    "상품 5만 개로 전후 속도를 같은 조건에서 잽니다.",
    "human",
    0,
    "codex",
  ],
  [
    "m8",
    "아람",
    "experimenter",
    "검색어 품질",
    "실제로 쓴 검색어 400개로 결과가 맞는지 셉니다.",
    "cat",
    1,
    "claude",
  ],
  ["m9", "자람", "writer", "문서", "바뀐 점과 쓰는 법을 정리합니다.", "fox", 1, "claude"],
  [
    "m10",
    "초롱",
    "maker",
    "자동 완성",
    "글자를 칠 때 나오는 추천을 만듭니다.",
    "penguin",
    1,
    "codex",
  ],
  [
    "m11",
    "하람",
    "researcher",
    "사용 기록 분석",
    "사람들이 무엇을 찾다가 그만두는지 기록에서 찾습니다.",
    "dog",
    1,
    "claude",
  ],
  [
    "m12",
    "해솔",
    "critic",
    "화면 살펴보기",
    "처음 쓰는 사람의 눈으로 화면을 확인합니다.",
    "robot",
    1,
    "antigravity",
  ],
];

const taskNames: [string, string, TeamTask["state"], string | undefined, string[]][] = [
  [
    "지금 검색이 느린 까닭 재기",
    "상품 5만 개를 넣고 검색어 40개로 응답 시간을 잰다. 어디서 시간이 가는지 표로 남긴다.",
    "done",
    "m7",
    [],
  ],
  ["작은 쇼핑몰이 쓰는 검색 방법 조사", "공식 문서와 소스에서 확인한 것만 쓴다.", "done", "m2", []],
  [
    "검색 기록에서 실패한 검색어 모으기",
    "결과가 없었거나 바로 나간 검색어를 모은다.",
    "done",
    "m11",
    [],
  ],
  [
    "색인 표 만들기",
    "이름, 초성, 분류, 태그를 한 표에 담는다. 옮기는 명령을 함께 둔다.",
    "done",
    "m4",
    ["T1", "T2"],
  ],
  ["상품을 저장할 때 색인 고치기", "저장, 품절, 삭제 세 경우를 모두 다룬다.", "done", "m4", ["T4"]],
  [
    "검색 API를 색인 위로 옮기기",
    "응답 모양은 그대로 둔다. 느린 길은 지운다.",
    "done",
    "m5",
    ["T4"],
  ],
  ["초성 검색", "ㅋㄷㅋ처럼 초성만 쳐도 찾는다.", "merging", "m4", ["T4"]],
  [
    "오타가 있어도 찾기",
    "한 글자 틀린 이름까지 찾는다. 응답은 200 ms를 넘지 않는다.",
    "doing",
    "m5",
    ["T6"],
  ],
  [
    "검색 결과 화면 고치기",
    "결과 수, 정렬, 품절 표시. 좁은 화면에서도 같다.",
    "doing",
    "m6",
    ["T6"],
  ],
  [
    "새 검색의 속도 재기",
    "T1과 같은 조건, 같은 검색어. 서버를 새로 켠 직후와 10분 뒤를 따로 잰다.",
    "doing",
    "m7",
    ["T6"],
  ],
  ["검색어 400개로 품질 세기", "첫 다섯 개 안에 맞는 상품이 있는 비율.", "doing", "m8", ["T6"]],
  ["자동 완성", "두 글자부터 추천 여덟 개. 키보드로 고를 수 있어야 한다.", "open", "m10", ["T7"]],
  ["자동 완성 화면", "", "open", undefined, ["T12"]],
  ["결제 기록과 잇기", "검색에서 산 비율을 보려면 결제 표를 읽어야 한다.", "blocked", "m11", []],
  ["품절 상품을 뒤로 보내기", "", "done", "m5", ["T6"]],
  [
    "검색 결과가 없을 때 화면",
    "비슷한 이름 세 개와 많이 찾는 분류를 보여 준다.",
    "open",
    "m6",
    ["T8", "T9"],
  ],
  ["색인을 처음부터 다시 만드는 명령", "", "done", "m4", ["T4"]],
  ["옛 검색 코드 지우기", "아무도 부르지 않는 것을 확인하고 지운다.", "open", "m5", ["T10", "T11"]],
  ["외부 검색 서비스 붙여 보기", "", "dropped", "m2", []],
  ["시험 더하기: 저장하고 바로 찾기", "", "done", "m5", ["T6"]],
  ["느린 질의 기록 남기기", "300 ms가 넘은 검색을 하루 단위로 남긴다.", "open", undefined, ["T10"]],
  ["검색 API 문서", "", "open", "m9", ["T8"]],
  ["운영자를 위한 안내", "색인을 다시 만드는 때와 방법.", "open", "m9", ["T18"]],
  ["캐시를 앞에 두기", "", "dropped", "m10", []],
  [
    "처음 쓰는 사람의 눈으로 확인",
    "휴대폰 크기와 큰 화면에서 한 번씩.",
    "open",
    "m12",
    ["T9", "T16"],
  ],
];
const taskResults: Record<string, string> = {
  T1: "검색 한 번에 평균 0.82초이고, 그 가운데 0.61초가 상품 이름을 글자마다 비교하는 데 들어갑니다. 상품이 두 배가 되면 시간도 두 배가 됩니다. 같은 검색어를 다시 쳐도 빨라지지 않습니다. 숫자는 `results/before.csv`에 있습니다.",
  T2: "데이터베이스에 있는 전문 검색으로 충분합니다. 상품 10만 개까지는 따로 검색 서버를 둘 이유를 찾지 못했습니다. 다만 한국어는 글자 두 개씩 끊어 색인해야 하고, 그때 색인이 원래 표의 1.7배가 됩니다.",
  T3: "최근 90일 기록에서 결과가 없던 검색어 1,204개를 모았습니다. 41%는 띄어쓰기, 23%는 한 글자 오타, 9%는 초성입니다.",
  T4: "색인 표 `product_search`를 만들고 상품 5만 개를 옮겼습니다. 옮기는 데 18초 걸립니다. 되돌리는 명령도 함께 넣었습니다.",
  T5: "저장, 품절, 삭제 모두 같은 거래 안에서 색인을 고칩니다. 시험 9개를 더했고 모두 통과했습니다.",
  T6: "`GET /api/search`가 새 색인을 씁니다. 응답 모양은 그대로입니다. 평균 0.09초이고 시험 31개가 통과했습니다.",
  T15: "품절 상품은 같은 점수일 때만 뒤로 갑니다.",
  T17: "`npm run search:rebuild`를 넣었습니다. 5만 개에 18초, 도는 동안에도 검색은 옛 색인으로 됩니다.",
  T20: "저장하고 바로 찾는 시험 6개를 더했습니다.",
};

const opinions: Partial<TeamOpinion>[] = [
  {
    title: "지금 데이터베이스의 전문 검색을 쓰자",
    text: "검색 서버를 따로 두지 않고 지금 쓰는 데이터베이스에서 찾는다. 상품 이름을 두 글자씩 끊은 색인을 만들면 한국어도 찾을 수 있다. 새로 켜 둘 것은 없다.",
    reason:
      "상품이 5만 개뿐이고, 서버가 하나 늘면 운영하는 사람이 돌봐야 할 것도 늘어난다. 시험해 보니 5만 개에서 평균 0.09초였다.",
    by: "m2",
    state: "kept",
    decidedBy: "m1",
    decision:
      "속도가 목표보다 다섯 배 빠르고, 운영하는 사람이 한 명이라 새 서버를 둘 수 없습니다. 상품이 10만 개를 넘으면 다시 봅니다.",
    stances: [
      {
        member: "m10",
        stance: "against",
        text: "오타를 잡는 기능은 검색 서버에 이미 있습니다. 데이터베이스로 하면 우리가 만들어야 하고, 그 코드도 돌봐야 할 것입니다.",
        at: 0,
      },
      {
        member: "m7",
        stance: "for",
        text: "재 봤습니다. 5만 개에서 평균 0.09초, 가장 느린 것도 0.21초입니다.",
        at: 0,
      },
      {
        member: "m10",
        stance: "changed",
        text: "숫자를 보고 생각을 바꿨습니다. 오타는 T8에서 한 글자까지만 다루면 충분합니다.",
        at: 0,
      },
    ],
  },
  {
    title: "초성은 색인에 따로 한 칸",
    text: "상품을 저장할 때 이름의 초성을 뽑아 따로 한 칸에 넣는다. 검색어가 모두 초성일 때만 그 칸을 찾는다.",
    reason: "검색할 때마다 초성으로 바꾸면 느리고, 이름과 섞으면 엉뚱한 상품이 나온다.",
    by: "m4",
    state: "kept",
    decidedBy: "m1",
    decision:
      "칸 하나에 6 MB라 부담이 없고, 섞었을 때 엉뚱한 결과가 12% 나온 것을 새벽이 확인했습니다.",
    stances: [
      {
        member: "m8",
        stance: "for",
        text: "섞어서 재 보니 400개 가운데 48개에서 엉뚱한 상품이 첫째로 나왔습니다.",
        at: 0,
      },
    ],
  },
  {
    title: "오타를 두 글자까지 잡자",
    text: "검색어에서 두 글자까지 틀려도 맞는 상품을 보여 준다. 지금은 한 글자까지만 봐준다.",
    reason: "기록을 보면 긴 이름에서 두 글자를 틀리는 경우도 있다.",
    by: "m11",
    state: "disputed",
    stances: [
      {
        member: "m8",
        stance: "against",
        text: "두 글자까지 넓히면 네 글자 이름은 절반이 바뀌어도 맞는 것으로 봅니다. 400개로 재 보니 맞는 상품이 첫째로 나온 비율이 91%에서 78%로 떨어졌습니다. 근거는 `results/typo-2.csv`에 있습니다.",
        at: 0,
      },
      {
        member: "m5",
        stance: "against",
        text: "응답도 0.31초가 되어 약속한 0.2초를 넘습니다.",
        at: 0,
      },
      {
        member: "m11",
        stance: "for",
        text: "여섯 글자가 넘는 이름에만 쓰면 어떨까요? 기록에서 두 글자를 틀린 검색어 61개 가운데 54개가 여섯 글자 이상입니다. 그러면 짧은 이름이 섞이는 문제는 없습니다.",
        at: 0,
      },
      {
        member: "m8",
        stance: "changed",
        text: "여섯 글자 이상으로 줄이면 91%가 유지되는지 지금 다시 재고 있습니다. 유지되면 반대하지 않겠습니다.",
        at: 0,
      },
    ],
  },
  {
    title: "결과가 없으면 비슷한 이름 세 개",
    text: "검색 결과가 없을 때 빈 화면 대신 이름이 비슷한 상품 세 개를 보여 준다. 오타 찾기에서 쓰는 거리를 그대로 쓴다.",
    reason: "기록에서 결과가 없으면 10명 가운데 7명이 바로 나갔다.",
    by: "m11",
    state: "kept",
    decidedBy: "m1",
    decision:
      "만드는 데 반나절이면 되고, 나가는 사람을 줄이는 가장 싼 방법입니다. T16으로 넣었습니다.",
    stances: [
      { member: "m12", stance: "for", text: "처음 쓰는 사람은 빈 화면을 고장으로 봅니다.", at: 0 },
    ],
  },
  {
    title: "검색어를 하루 동안 기억하자",
    text: "한 번 찾은 결과를 하루 동안 기억해 두고, 같은 검색어가 들어오면 데이터베이스를 거치지 않고 바로 답한다.",
    reason: "같은 검색어가 하루에 평균 서른 번 들어온다.",
    by: "m10",
    state: "dropped",
    decidedBy: "m1",
    decision: "이미 0.09초라 얻는 것이 0.05초뿐인데, 품절이 하루 늦게 보이는 문제가 생깁니다.",
    stances: [
      {
        member: "m5",
        stance: "against",
        text: "품절된 상품이 하루 동안 그대로 보입니다. 저장할 때마다 지우면 기억해 두는 뜻이 없습니다.",
        at: 0,
      },
      {
        member: "m7",
        stance: "against",
        text: "캐시를 켜고 재면 0.04초, 끄면 0.09초입니다. 사람은 구별하지 못합니다.",
        at: 0,
      },
    ],
  },
  {
    title: "처음 정렬은 '맞는 순'",
    text: "검색 결과의 첫 정렬을 '많이 팔린 순'에서 '맞는 순'으로 바꾼다. 사용자가 고른 정렬은 그대로 기억한다.",
    by: "m12",
    state: "kept",
    decidedBy: "m1",
    decision: "지금은 '양말'을 치면 양말이 아니라 많이 팔린 신발이 먼저 나옵니다.",
    stances: [
      {
        member: "m9",
        stance: "against",
        text: "매출은 많이 팔린 순이 더 나올 수 있습니다. 확인하지 않고 바꾸면 안 됩니다.",
        at: 0,
      },
      {
        member: "m8",
        stance: "for",
        text: "400개로 재 보니 맞는 상품이 첫째로 나온 비율이 54%에서 91%가 됩니다.",
        at: 0,
      },
    ],
  },
  {
    title: "자동 완성은 두 글자부터",
    text: "한 글자를 쳤을 때는 추천을 띄우지 않고, 두 글자부터 여덟 개를 보여 준다.",
    reason: "한 글자는 추천이 너무 많고, 세 글자는 이미 다 친 뒤다.",
    by: "m10",
    state: "open",
    stances: [
      { member: "m6", stance: "for", text: "화면에서도 두 글자부터가 덜 번쩍입니다.", at: 0 },
    ],
  },
  {
    title: "색인은 저장과 같은 거래에서",
    text: "상품을 저장하는 거래 안에서 색인도 함께 고친다. 둘 가운데 하나가 실패하면 둘 다 되돌린다.",
    reason: "따로 하면 저장은 됐는데 검색에 안 나오는 상품이 생긴다.",
    by: "m4",
    state: "kept",
    decidedBy: "m1",
    decision: "저장이 4 ms 느려지지만 어긋날 일이 없습니다.",
    stances: [],
  },
  {
    title: "가격 구간 거르기도 함께",
    text: "검색 결과 위에 가격 구간을 고르는 단추 네 개를 놓는다. 색인에 값이 있어 느려지지 않는다.",
    by: "m6",
    state: "dropped",
    decidedBy: "m1",
    decision: "이번 목표가 아닙니다. 할 일 목록 끝에 적어 두었습니다.",
    stances: [
      {
        member: "m9",
        stance: "against",
        text: "목표는 빠르고 맞는 검색입니다. 거르기는 다른 일입니다.",
        at: 0,
      },
    ],
  },
  {
    title: "분류 이름도 색인에",
    text: "상품 이름 옆에 분류 이름도 넣어서, 분류와 이름을 섞어 쳐도 찾게 한다.",
    reason: "'겨울 양말'처럼 분류와 이름을 섞어 치는 경우가 14%다.",
    by: "m8",
    state: "kept",
    decidedBy: "m1",
    decision: "색인이 9% 커지는 대신 섞어 친 검색어가 모두 맞게 나옵니다.",
    stances: [],
  },
  {
    title: "띄어쓰기는 지우고 비교",
    text: "검색어와 상품 이름에서 띄어쓰기를 모두 지운 뒤 비교한다. '겨울양말'과 '겨울 양말'이 같아진다.",
    by: "m2",
    state: "dropped",
    decidedBy: "m2",
    decision: "제가 낸 의견인데 '아이 옷'과 '아이옷장'을 구별하지 못해 거둡니다.",
    stances: [
      {
        member: "m3",
        stance: "against",
        text: "'아이 옷'을 치면 '아이옷장'이 먼저 나옵니다. 시험 두 개가 그래서 깨집니다.",
        at: 0,
      },
    ],
  },
  {
    title: "검색 화면의 글자를 15px로",
    text: "검색 화면의 글자 크기를 15px로 키우자. 지금은 13px이라 휴대폰에서 상품 이름과 값이 잘 구별되지 않습니다. 화면을 390px로 놓고 여섯 사람의 흐름을 따라가 보니, 읽으려고 두 번 넘게 확대하는 곳이 결과 목록이었습니다.\n\n- 이름 15px, 값은 굵게 15px\n- 상표와 배송은 13px 그대로\n- 한 화면에 보이는 상품은 여섯 개에서 다섯 개로 줄어듭니다\n\n정렬 단추와 `result-list.tsx`의 줄 간격은 건드리지 않습니다. 이름이 두 줄을 넘으면 자르게 되어 있어 화면이 밀리지 않습니다. 반대가 있다면 한 화면에 보이는 개수가 줄어드는 쪽일 텐데, 찾는 상품이 첫째로 나오는 비율이 91%라서 개수보다 읽히는 것이 먼저라고 봅니다.",
    by: "m12",
    state: "open",
    stances: [],
  },
  {
    text: "느린 검색은 300 ms부터 기록하자.",
    reason: "200 ms로 하면 하루 기록의 8%가 남아 볼 것이 너무 많다.",
    by: "m7",
    state: "kept",
    decidedBy: "m1",
    decision: "하루 20줄쯤이라 사람이 읽을 수 있습니다.",
    stances: [],
  },
  {
    title: "영어로 친 한글도 찾자",
    text: "한/영 전환을 잊고 친 'didakf'을 '양말'로 바꿔서도 찾는다.",
    reason: "기록에서 3%가 한/영 전환을 잊은 검색어였다.",
    by: "m11",
    state: "disputed",
    stances: [
      {
        member: "m3",
        stance: "against",
        text: "영어 상표와 겹칩니다. 'nike'를 한글로 바꾸면 '쟈ㅏㄷ'가 되는데, 두 번 찾으면 응답이 두 배가 됩니다. 결과가 없을 때만 한 번 더 찾는 쪽이 낫습니다.",
        at: 0,
      },
    ],
  },
];

/** Things said on the way, for the long middle of the log. */
const chatter: [string, string, string][] = [
  ["m4", "m5", "색인 표에 `updated_at`을 넣었습니다. 검색 API에서 정렬에 쓰시면 됩니다."],
  ["m5", "all", "검색 API의 응답 모양은 그대로 두었습니다. 화면은 고치지 않아도 돌아갑니다."],
  [
    "m7",
    "all",
    "재는 조건을 맞췄습니다. 상품 5만 개, 검색어 40개, 서버를 새로 켜고 1분 뒤부터 셉니다.",
  ],
  [
    "m8",
    "m5",
    "'겨울 양말 아이'처럼 세 낱말을 치면 결과가 없습니다. 낱말을 모두 만족해야 하는 것으로 되어 있어서입니다.",
  ],
  [
    "m3",
    "m7",
    "평균만 있고 가장 느린 값이 없습니다. 사람이 느끼는 것은 느린 쪽입니다. 백 번 가운데 다섯 번째로 느린 값도 함께 적어 주세요.",
  ],
  [
    "m2",
    "all",
    "공식 문서를 확인했습니다. 두 글자씩 끊는 색인은 한 글자 검색에 쓰이지 않습니다. 한 글자일 때는 앞부분만 비교해야 합니다.",
  ],
  [
    "m6",
    "m12",
    "좁은 화면에서 정렬 단추가 두 줄이 됩니다. 이름을 줄이는 것과 아래로 내리는 것 가운데 무엇이 나을까요?",
  ],
  ["m12", "m6", "아래로 내리는 쪽이 낫습니다. 줄인 이름은 처음 보는 사람이 모릅니다."],
  [
    "m11",
    "all",
    "기록에서 보면 검색한 사람 열 명 가운데 네 명이 검색어를 고쳐서 다시 칩니다. 띄어쓰기를 고친 경우가 가장 많습니다.",
  ],
  [
    "m9",
    "m1",
    "운영 안내에 색인을 다시 만드는 때를 적으려고 합니다. 상품을 한꺼번에 넣은 뒤와 분류를 바꾼 뒤, 두 경우가 맞나요?",
  ],
  [
    "m1",
    "m9",
    "맞습니다. 분류 이름만 바꾼 경우도 넣어 주세요. O10으로 분류 이름이 색인에 들어갔습니다.",
  ],
  ["m10", "m4", "자동 완성은 초성 칸을 그대로 쓰려고 합니다. T7이 합쳐지면 시작하겠습니다."],
];
const turnEnds = [
  "색인 표에 분류 이름을 더하고 상품 5만 개를 다시 옮겼습니다.",
  "검색어 40개로 다시 재서 평균 0.09초를 확인했습니다.",
  "저장, 품절, 삭제 세 경우의 시험을 더했고 모두 통과합니다.",
  "정렬을 '맞는 순'으로 바꾸고 화면의 이름도 함께 고쳤습니다.",
  "질문 두 개에 답하고, 두 글자 색인의 제한을 문서에서 확인했습니다.",
  "느린 검색 세 개의 원인을 찾았습니다. 모두 한 글자 검색이었습니다.",
  "다툼을 정하고 새 할 일 두 개를 더했습니다.",
];

const diffOf = (path: string) => `--- a/${path}
+++ b/${path}
@@ -12,15 +12,24 @@ export async function searchProducts(input: SearchInput) {
   const words = input.text.trim().split(/\\s+/).filter(Boolean);
   if (!words.length) return { items: [], total: 0 };
-  const all = await db.product.findMany();
-  const items = all.filter((product) =>
-    words.every((word) => product.name.includes(word)),
-  );
+  // 두 글자씩 끊은 색인은 한 글자 검색에 쓰이지 않는다.
+  const [short, long] = split(words, (word) => word.length < 2);
+  const items = await db.$queryRaw<SearchRow[]>\`
+    SELECT product_id, rank
+    FROM product_search
+    WHERE product_search MATCH \${match(long)}
+      \${short.length ? prefix(short) : empty}
+    ORDER BY rank
+    LIMIT \${input.limit}\`;
   return {
-    items: items.slice(0, input.limit),
+    items: await withStock(items),
     total: items.length,
   };
 }
@@ -41,6 +50,13 @@ function match(words: string[]) {
   return words.map((word) => \`"\${word.replaceAll('"', '""')}"\`).join(" ");
 }
+
+/** 한 글자까지 틀린 이름을 찾는다. 네 글자보다 짧으면 넓히지 않는다. */
+export function near(word: string) {
+  if ([...word].length < 4) return [word];
+  return oneApart(word);
+}
`;
const codeChanges: TeamCodeChange[] = [
  { path: "src/search/search-products.ts", added: 41, removed: 12, state: "changed" },
  { path: "src/search/typo.ts", added: 64, removed: 0, state: "new" },
  { path: "src/search/initials.ts", added: 38, removed: 0, state: "new" },
  { path: "src/search/index-table.sql", added: 22, removed: 0, state: "new" },
  { path: "src/products/save-product.ts", added: 19, removed: 4, state: "changed" },
  { path: "src/products/remove-product.ts", added: 8, removed: 1, state: "changed" },
  { path: "src/api/search-route.ts", added: 14, removed: 37, state: "changed" },
  { path: "src/pages/search/result-list.tsx", added: 57, removed: 23, state: "changed" },
  { path: "src/pages/search/sort-menu.tsx", added: 12, removed: 9, state: "changed" },
  { path: "scripts/rebuild-search.ts", added: 46, removed: 0, state: "new" },
  { path: "src/search/old-search.ts", added: 0, removed: 118, state: "gone" },
  { path: "test/search.test.ts", added: 203, removed: 6, state: "changed" },
  { path: "package.json", added: 1, removed: 0, state: "changed" },
];

const held =
  "docker restart shop-db && sleep 5 && node scripts/bench-search.mjs --cold --out results/cold.csv";

export type TeamFixture = ReturnType<typeof sampleTeam>;

export function sampleTeam({ entries = 600, now = Date.now(), id = "shopsearch" } = {}) {
  const start = now - 3 * 60 * minute - 12 * minute;
  // The same numbers every time.
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % below;
  };
  const log: TeamEvent[] = [];
  const turns: TeamTurn[] = [];
  const steps = new Map<string, TeamStep[]>();
  let at = start;
  const add = (event: Omit<Plain<TeamEvent>, "at"> & { at?: number }) => {
    log.push({ seq: log.length + 1, at, ...event });
    return log.length;
  };
  const turnOf = (
    member: string,
    why: string,
    ms: number,
    text: string,
    more: Partial<TeamTurn> = {},
  ) => {
    const turn: TeamTurn = {
      id: `turn${turns.length + 1}`,
      member,
      why,
      startedAt: at - ms,
      endedAt: at,
      how: "done",
      text,
      ...more,
    };
    const made = sampleSteps(turn, 12 + random(14));
    const count = (...kinds: TeamStep["kind"][]) =>
      made.filter((one) => kinds.includes(one.kind)).length;
    turn.did = {
      files: count("edit"),
      commands: count("command"),
      reads: count("read"),
      searches: count("search", "web"),
    };
    turns.push(turn);
    steps.set(turn.id, made);
    return turn;
  };
  const title = (number: number) => taskNames[number - 1][0];

  /* the beginning */
  add({ kind: "state", what: "started", who: "harbor" });
  at += 6 * minute;
  add({
    kind: "note",
    what: "plan",
    who: "m1",
    text: "먼저 지금 검색이 왜 느린지 재고, 사람들이 무엇을 찾다가 실패하는지 기록에서 모읍니다. 그 숫자를 보고 방법을 고릅니다.\n\n1. 재기와 조사 (새벽, 나래, 하람)\n2. 색인과 검색 API (라온, 마루)\n3. 화면과 자동 완성 (바다, 초롱)\n4. 같은 조건으로 다시 재고, 다른 회사의 AI가 틀린 곳을 찾기\n\n끝났다고 볼 조건: 상품 5만 개에서 95%의 검색이 0.2초 안에 끝나고, 검색어 400개 가운데 90%에서 맞는 상품이 첫 다섯 개 안에 있습니다.",
  });
  for (const [member, , , , duty] of people.slice(1, 8))
    add({ kind: "member", what: "joined", who: member, text: duty });
  add({
    kind: "note",
    what: "check",
    who: "m1",
    text: "검사 명령: npm test && npm run build",
    why: "두 명령이 모두 통과해야 합칩니다.",
  });
  for (let n = 1; n <= 14; n++)
    add({ kind: "task", what: "added", who: "m1", ref: `T${n}`, task: `T${n}`, text: title(n) });
  at += minute;
  add({
    kind: "gather",
    what: "called",
    who: "m1",
    ref: "G1",
    text: "새 검색을 무엇으로 만들까요? 상품은 5만 개이고 한 해에 1만 개쯤 늘어납니다. 운영하는 사람은 한 명입니다.",
  });
  at += 3 * minute;
  const views: [string, string][] = [
    [
      "m2",
      "데이터베이스의 전문 검색이면 됩니다. 문서를 보면 두 글자씩 끊는 방식이 한국어에 맞고, 10만 개까지는 빠릅니다. 새 서버를 두면 켜 놓고 지켜볼 것이 하나 더 생깁니다.",
    ],
    [
      "m4",
      "색인 표를 하나 두고 상품을 저장할 때 함께 고치면 됩니다. 어려운 것은 검색이 아니라 색인이 상품과 어긋나지 않게 하는 일입니다.",
    ],
    [
      "m7",
      "먼저 무엇이 느린지부터 확인해야 합니다. 지금 시간의 74%는 비교가 아니라 상품 사진 주소를 하나씩 읽는 데 들어갈 수도 있습니다.",
    ],
    [
      "m10",
      "검색 서버를 따로 두는 쪽입니다. 오타, 비슷한 말, 자동 완성이 이미 들어 있어 우리가 만들 것이 줄어듭니다.",
    ],
  ];
  for (const [who, text] of views) {
    at += minute;
    add({ kind: "say", what: "first", who, to: "all", ref: "G1", text });
  }
  add({ kind: "gather", what: "answers", who: "harbor", ref: "G1" });
  const answers: [string, string][] = [
    ["m7", "재 봤습니다. 사진 주소가 아니라 이름 비교가 0.61초입니다. 제 짐작이 틀렸습니다."],
    [
      "m10",
      "오타와 자동 완성을 우리가 만들어도 된다면 서버를 하나 늘릴 이유는 약해집니다. 두 글자까지 틀린 것을 잡을 때만 차이가 납니다.",
    ],
    [
      "m2",
      "초롱의 말대로 오타는 데이터베이스가 해 주지 않습니다. 다만 한 글자까지는 60줄이면 만들 수 있습니다.",
    ],
    [
      "m4",
      "저장과 색인을 한 거래로 묶으면 어긋날 일이 없습니다. 서버를 따로 두면 이것이 안 됩니다.",
    ],
  ];
  for (const [who, text] of answers) {
    at += minute;
    add({ kind: "say", what: "answer", who, to: "all", ref: "G1", text });
  }
  at += 2 * minute;
  add({ kind: "gather", what: "deciding", who: "harbor", ref: "G1" });
  add({
    kind: "gather",
    what: "over",
    who: "m1",
    ref: "G1",
    text: "데이터베이스의 전문 검색으로 갑니다. 색인은 상품을 저장하는 거래 안에서 고치고, 오타는 한 글자까지만 우리가 만듭니다. 상품이 10만 개를 넘으면 다시 봅니다.",
  });

  const made: TeamOpinion[] = opinions.map((opinion, index) => ({
    id: `O${index + 1}`,
    text: "",
    by: "m1",
    state: "open",
    ...opinion,
    at: start + (20 + index * 11) * minute,
    ...(index < 2 ? { gathering: "G1" } : {}),
    stances: (opinion.stances || []).map((stance, n) => ({
      ...stance,
      at: start + (22 + index * 11 + n * 2) * minute,
    })),
    ...(opinion.decidedBy ? { decidedAt: start + (30 + index * 11) * minute } : {}),
  }));

  /* the long middle, up to where the last quarter of an hour begins */
  const ending = 28;
  const middle = Math.max(0, entries - ending - log.length);
  const from = at;
  const until = now - 16 * minute;
  // What the opinions went through, spread over the middle.
  const spread: ((n: number) => void)[] = made
    .slice(0, 13)
    .flatMap((opinion) => [
      () =>
        add({
          kind: "opinion",
          what: "offered",
          who: opinion.by,
          ref: opinion.id,
          text: opinion.text,
          why: opinion.reason,
        }),
      ...opinion.stances.map(
        (stance) => () =>
          add({
            kind: "opinion",
            what: stance.stance,
            who: stance.member,
            ref: opinion.id,
            text: stance.text,
          }),
      ),
      ...(opinion.decidedBy
        ? [
            () =>
              add({
                kind: "opinion",
                what: opinion.state,
                who: opinion.decidedBy!,
                ref: opinion.id,
                text: opinion.text,
                why: opinion.decision,
              }),
          ]
        : []),
    ]);
  const doneTasks = Object.keys(taskResults).map((task) => () => {
    const owner = taskNames[Number(task.slice(1)) - 1][3]!;
    add({ kind: "task", what: "done", who: owner, ref: task, task, text: taskResults[task] });
    add({
      kind: "merge",
      what: "merged",
      who: owner,
      ref: task,
      task,
      files: codeChanges.slice(0, 2 + random(4)).map((change) => change.path),
    });
  });
  let said = 0,
    lastAsk: { seq: number; from: string; to: string } | undefined;
  for (let n = 0; log.length < entries - ending; n++) {
    at = Math.min(until, from + Math.floor(((until - from) * n) / Math.max(1, middle)));
    if (n % 9 === 3 && spread.length) spread.shift()!(n);
    else if (n % 43 === 9 && doneTasks.length) doneTasks.shift()!();
    else if (n % 5 === 1) {
      const member = people[random(people.length)][0];
      const ms = (2 + random(16)) * minute;
      const task =
        taskNames.findIndex(([, , state, owner]) => owner === member && state !== "open") + 1;
      const own = task && random(3) ? { task: `T${task}` } : {};
      const turn = turnOf(
        member,
        own.task
          ? `${own.task} 이어서`
          : ["나래의 질문", "들어온 결과 살펴보기", "모임 G1"][random(3)],
        ms,
        turnEnds[random(turnEnds.length)],
        own,
      );
      add({
        kind: "turn",
        what: "over",
        who: member,
        turn: turn.id,
        ms,
        did: turn.did,
        text: turn.text,
        ...own,
      });
    } else if (n % 11 === 4) {
      const [who, to] = [people[1 + random(9)][0], people[random(11)][0]];
      if (who === to) continue;
      lastAsk = {
        seq: add({
          kind: "ask",
          who,
          to,
          text: [
            "색인 파일은 어디에 두셨나요? 제 사본에는 없습니다.",
            "이 숫자는 서버를 새로 켠 뒤에 잰 것인가요?",
            "정렬을 바꾸면 옛 주소로 들어온 사람은 어떻게 되나요?",
          ][random(3)],
        }),
        from: who,
        to,
      };
    } else if (lastAsk && n % 11 === 6) {
      add({
        kind: "reply",
        who: lastAsk.to,
        to: lastAsk.from,
        ref: `#${lastAsk.seq}`,
        text: [
          "`data/search.db`입니다. 저장소에는 넣지 않았고 `npm run search:rebuild`로 만들 수 있습니다.",
          "네, 새로 켜고 1분 뒤부터 쟀습니다. 켠 직후의 값은 따로 적었습니다.",
          "주소에 정렬이 들어 있으면 그대로 따릅니다. 없는 경우만 바뀝니다.",
        ][random(3)],
      });
      lastAsk = undefined;
    } else if (n % 23 === 12) {
      const task = `T${15 + random(8)}`;
      add({ kind: "task", what: "started", who: people[3 + random(6)][0], ref: task, task });
    } else {
      const [who, to, text] = chatter[said++ % chatter.length];
      const task = `T${4 + random(8)}`;
      add(n % 4 ? { kind: "say", who, to, text } : { kind: "say", who, to: task, task, text });
    }
  }

  /* the last quarter of an hour, written out */
  at = now - 15 * minute;
  const step = (seconds: number) => (at += seconds * 1000);
  add({ kind: "check", what: "failed", who: "harbor", ref: "C2", code: 1, ms: 94_000 });
  step(40);
  add({
    kind: "say",
    who: "m1",
    to: "m5",
    text: "검사에서 시험 두 개가 깨졌습니다. 둘 다 띄어쓰기가 있는 검색어입니다. T8보다 먼저 봐 주세요.",
  });
  step(50);
  add({
    kind: "opinion",
    what: "offered",
    who: "m11",
    ref: "O14",
    text: opinions[13].text,
    why: opinions[13].reason,
  });
  step(35);
  const asked = add({
    kind: "ask",
    who: "m5",
    to: "m2",
    text: "두 글자씩 끊은 색인에서 '아이 옷'처럼 한 글자 낱말이 섞이면 문서에는 어떻게 하라고 되어 있나요? 제가 재 보니 한 글자 낱말은 아예 무시됩니다.",
  });
  step(20);
  add({
    kind: "task",
    what: "blocked",
    who: "m11",
    ref: "T14",
    task: "T14",
    why: "결제 표는 읽을 권한이 없습니다. 접근 권한이나 이름을 지운 사본이 있어야 합니다.",
  });
  step(60);
  const t7 = turnOf(
    "m2",
    "마루의 질문",
    95_000,
    "두 글자 색인에서 한 글자 낱말을 다루는 방법을 문서에서 찾아 답했습니다.",
  );
  add({
    kind: "reply",
    who: "m2",
    to: "m5",
    ref: `#${asked}`,
    text: "문서 4.3.1절에 있습니다. 한 글자 낱말은 색인으로 찾을 수 없으니 **앞부분 비교를 따로** 하라고 되어 있습니다.\n\n- 낱말이 하나이고 한 글자면 앞부분만 비교\n- 다른 낱말이 함께 있으면 색인으로 먼저 줄이고, 남은 것에서 한 글자를 비교\n\n두 번째가 빠릅니다. 5만 개에서 남는 것이 보통 200개 아래입니다.",
  });
  add({
    kind: "turn",
    what: "over",
    who: "m2",
    turn: t7.id,
    ms: 95_000,
    did: t7.did,
    text: t7.text,
  });
  step(45);
  add({
    kind: "opinion",
    what: "against",
    who: "m3",
    ref: "O14",
    text: opinions[13].stances![0].text,
  });
  step(30);
  add({
    kind: "user",
    who: "user",
    to: "all",
    text: "휴대폰으로 들어오는 사람이 더 많아. 화면은 작은 쪽을 먼저 봐 줘.",
  });
  step(25);
  add({
    kind: "reply",
    who: "m1",
    to: "user",
    ref: `#${log.length}`,
    text: "알겠습니다. T9와 T16에서 휴대폰 크기를 먼저 만들고, 해솔이 휴대폰 크기로 먼저 확인합니다.",
  });
  step(20);
  add({ kind: "task", what: "changed", who: "m1", ref: "T9", task: "T9" });
  add({
    kind: "say",
    who: "m1",
    to: "m6",
    text: "사용자가 휴대폰 화면을 먼저 봐 달라고 했습니다. 390px에서 시작해서 넓혀 주세요.",
  });
  step(70);
  const conflict = turnOf(
    "m4",
    "T7 이어서",
    11 * minute,
    "초성 검색을 끝냈습니다. 시험 14개가 통과했고, 합치기를 기다립니다.",
    { task: "T7" },
  );
  add({
    kind: "turn",
    what: "over",
    who: "m4",
    task: "T7",
    turn: conflict.id,
    ms: 11 * minute,
    did: conflict.did,
    text: conflict.text,
  });
  add({
    kind: "merge",
    what: "conflict",
    who: "m4",
    ref: "T7",
    task: "T7",
    files: ["src/search/search-products.ts", "test/search.test.ts"],
  });
  step(65);
  add({
    kind: "say",
    who: "m4",
    to: "m5",
    text: "`match()`를 둘 다 고쳐서 부딪혔습니다. 초성은 제 쪽 `initials.ts`로 옮기고, `match()`는 마루가 고친 것을 그대로 두겠습니다.",
  });
  step(30);
  add({
    kind: "note",
    what: "trial",
    who: "m7",
    text: "캐시를 켜고 끄면서 검색어 40개의 응답을 쟀습니다.",
    why: "켜면 0.04초, 끄면 0.09초입니다. 차이가 사람이 느끼는 크기보다 작습니다.",
    files: ["results/speed-after.csv"],
  });
  step(25);
  add({
    kind: "say",
    who: "m8",
    to: "all",
    text: "정렬을 바꾼 뒤 400개를 다시 셌습니다. 맞는 상품이 첫째로 나온 비율이 54%에서 **91%**로 올랐습니다. 남은 36개 가운데 22개는 한 글자 오타라 T8에서 풀립니다. 표는 `results/quality-2.csv`에 있습니다.",
    files: ["results/quality-2.csv"],
  });
  step(55);
  add({ kind: "opinion", what: "for", who: "m11", ref: "O3", text: opinions[2].stances![2].text });
  step(40);
  add({
    kind: "question",
    what: "asked",
    who: "m6",
    ref: "Q2",
    text: "검색 결과에서 품절 상품을 뒤로 보낼까요, 아예 빼고 단추로 켜게 할까요? 지금은 뒤로 보냅니다.",
  });
  step(35);
  add({
    kind: "opinion",
    what: "changed",
    who: "m8",
    ref: "O3",
    text: opinions[2].stances![3].text,
  });
  step(50);
  add({ kind: "check", what: "passed", who: "harbor", ref: "C3", code: 0, ms: 97_000 });
  step(30);
  const lead = turnOf(
    "m1",
    "들어온 결과 살펴보기",
    140_000,
    "검사가 다시 통과했습니다. 남은 것은 오타, 속도 재기, 결과 화면입니다.",
  );
  add({
    kind: "turn",
    what: "over",
    who: "m1",
    turn: lead.id,
    ms: 140_000,
    did: lead.did,
    text: lead.text,
  });
  step(40);
  add({
    kind: "question",
    what: "held",
    who: "m7",
    ref: "Q3",
    text: "도는 중인 데이터베이스를 껐다 켜려고 합니다.",
    why: held,
  });
  step(30);
  add({
    kind: "ask",
    who: "m6",
    to: "m12",
    text: "390px에서 결과 한 줄에 사진, 이름, 가격을 모두 넣으면 이름이 두 줄이 됩니다. 사진을 줄일까요, 가격을 아래로 내릴까요?",
  });
  const asked2 = log.length;
  step(45);
  add({
    kind: "reply",
    who: "m12",
    to: "m6",
    ref: `#${asked2}`,
    text: "가격을 아래로 내리는 쪽이 낫습니다. 사진이 72px보다 작으면 옷의 색을 구별하지 못합니다.",
  });
  step(35);
  add({
    kind: "say",
    who: "m3",
    to: "m7",
    text: "속도 표의 '평균'은 네 번 잰 값의 평균인데 첫 번째가 0.4초로 튑니다. 서버를 켠 직후라서 그런 것 같습니다. 첫 값을 빼지 말고 따로 적어 주세요.",
  });
  step(25);
  add({
    kind: "say",
    who: "m5",
    to: "all",
    text: "한 글자 낱말이 섞인 검색을 고쳤습니다. '아이 옷'이 이제 맞게 나오고 응답은 0.08초입니다. 오타 찾기로 돌아갑니다.",
  });
  step(40);
  add({ kind: "task", what: "added", who: "m1", ref: "T25", task: "T25", text: title(25) });

  const running: [string, string, string, number][] = [
    ["m4", "T7", "test/search.test.ts 고치는 중", 4 * minute],
    ["m5", "T8", "npm test -- typo 실행 중", 6 * minute],
    ["m6", "T9", "src/pages/search/result-list.tsx 고치는 중", 9 * minute],
    ["m7", "T10", "생각하는 중", 3 * minute],
  ];
  for (const [member, task, , ms] of running) {
    const turn: TeamTurn = {
      id: `turn${turns.length + 1}`,
      member,
      why: `${task} 이어서`,
      task,
      startedAt: now - ms,
    };
    turns.push(turn);
    steps.set(turn.id, sampleSteps({ ...turn, endedAt: now }, 26));
  }

  const runningOf = (member: string) =>
    turns.find((turn) => turn.member === member && !turn.endedAt);
  const members: TeamMember[] = people.map(
    ([member, name, role, job, duty, animal, outfit, provider], index) => {
      const own = turns.filter((turn) => turn.member === member);
      const running_ = running.find(([one]) => one === member);
      const last = own.filter((turn) => turn.endedAt).at(-1);
      return {
        id: member,
        name,
        role,
        job,
        duty,
        provider,
        animal,
        outfit,
        ...(index % 3 === 1
          ? { model: provider === "codex" ? "gpt-6-luna" : "sonnet", effort: "medium" }
          : {}),
        state: running_
          ? "working"
          : member === "m10"
            ? "queued"
            : member === "m12"
              ? "failed"
              : "asleep",
        place: role === "maker" ? "own" : role === "leader" ? "shared" : "shared",
        cwd: `/work/copies/${member}`,
        ...(role === "maker" ? { branch: `harbor/${id}/${member}` } : {}),
        ...(running_
          ? {
              task: running_[1],
              turn: runningOf(member)!.id,
              turnStartedAt: runningOf(member)!.startedAt,
            }
          : {}),
        ...(member === "m8" ? { task: "T11", waitsFor: "time", wakeAt: now + 24 * minute } : {}),
        ...(member === "m2" ? { waitsFor: "m5" } : {}),
        ...(member === "m12"
          ? { error: "agy 로그인이 풀렸습니다. 터미널에서 agy에 다시 로그인해 주세요." }
          : {}),
        turns: own.length,
        workedMs: own.reduce((sum, turn) => sum + ((turn.endedAt || now) - turn.startedAt), 0),
        tokens: { input: 1_200_000, cached: 980_000, output: 84_000 },
        ...(last ? { last: last.text, lastAt: last.endedAt } : {}),
        joinedAt: start + index * minute,
        addedBy: index ? "m1" : "user",
      };
    },
  );
  const over = (state: TeamTask["state"]) => state === "done" || state === "dropped";
  const tasks: TeamTask[] = taskNames.map(([name, detail, state, owner, after], index) => ({
    id: `T${index + 1}`,
    title: name,
    detail,
    state,
    after,
    by: "m1",
    ...(owner ? { owner } : {}),
    ...(taskResults[`T${index + 1}`]
      ? { result: taskResults[`T${index + 1}`], files: index % 3 ? [] : ["results/before.csv"] }
      : {}),
    ...(state === "blocked"
      ? { why: "결제 표는 읽을 권한이 없습니다. 접근 권한이나 이름을 지운 사본이 있어야 합니다." }
      : {}),
    ...(state === "dropped"
      ? { why: index === 18 ? "O1에서 따로 서버를 두지 않기로 했습니다." : "O5에서 버렸습니다." }
      : {}),
    createdAt: start + index * minute,
    ...(state === "open" ? {} : { startedAt: start + (10 + index * 6) * minute }),
    ...(over(state) ? { endedAt: start + (24 + index * 6) * minute } : {}),
  }));

  const team: Team = {
    id,
    title: "쇼핑몰 검색 빠르게",
    goal: "상품 검색이 너무 느리고 엉뚱한 것이 나와. 상품이 5만 개로 늘어도 금방 나오게 고치고, 오타나 초성으로 쳐도 찾게 해 줘.\n\n- 휴대폰에서도 편해야 해\n- 지금 주소로 들어오는 사람이 깨지면 안 돼\n- 얼마나 나아졌는지 숫자로 보여 줘",
    rules: "돈이 드는 외부 서비스는 쓰지 않는다. 지금 쓰는 검색 주소는 그대로 둔다.",
    hostId: "pc",
    cwd: "/work/shop",
    access: "full",
    copies: true,
    status: "working",
    phase: "work",
    limits: { ...defaultTeamLimits(), members: 12, atOnce: 5 },
    createdAt: start,
    startedAt: start + 20_000,
    updatedAt: now,
    line: "검색은 0.82초에서 **0.09초**가 됐고 맞는 상품이 첫째로 나오는 비율은 **91%**입니다. 남은 것은 오타, 휴대폰 화면, 속도를 다시 재는 일입니다.",
    members,
    tasks,
    opinions: made,
    gatherings: [
      {
        id: "G1",
        topic: log.find((event) => event.kind === "gather" && event.what === "called")!.text!,
        by: "m1",
        members: ["m2", "m4", "m7", "m10"],
        stage: "over",
        ready: [],
        at: start + 8 * minute,
        endedAt: start + 21 * minute,
        conclusion: log.find((event) => event.kind === "gather" && event.what === "over")!.text!,
      },
    ],
    questions: [
      {
        id: "Q1",
        member: "m1",
        kind: "question",
        text: "옛 검색 주소를 언제까지 남겨 둘까요?",
        state: "answered",
        answer: "계속 남겨 둬",
        at: start + 30 * minute,
        answeredAt: start + 41 * minute,
      },
      {
        id: "Q2",
        member: "m6",
        kind: "question",
        text: "검색 결과에서 품절 상품을 뒤로 보낼까요, 아예 빼고 단추로 켜게 할까요? 지금은 뒤로 보냅니다.",
        options: ["뒤로 보내기", "빼고 단추로 켜기"],
        state: "open",
        at: now - 5 * minute,
      },
      {
        id: "Q3",
        member: "m7",
        kind: "permission",
        text: "도는 중인 데이터베이스를 껐다 켜려고 합니다.",
        detail: held,
        state: "open",
        at: now - 3 * minute,
      },
    ],
    checks: [
      {
        id: "C1",
        command: "npm test && npm run build",
        by: "m1",
        startedAt: start + 70 * minute,
        endedAt: start + 71.5 * minute,
        code: 0,
        tail: "# tests 214\n# pass 214\n# fail 0\n\nvite build\n✓ 412 modules transformed.\n✓ built in 6.31s",
      },
      {
        id: "C2",
        command: "npm test && npm run build",
        by: "m1",
        startedAt: now - 16.5 * minute,
        endedAt: now - 15 * minute,
        code: 1,
        tail: "✖ 띄어쓰기가 있는 검색어: '아이 옷' (12.4ms)\n  AssertionError: 아이옷장 !== 아이 옷\n✖ 한 글자 낱말이 섞인 검색 (8.1ms)\n  AssertionError: 0 !== 14\n\n# tests 231\n# pass 229\n# fail 2",
      },
      {
        id: "C3",
        command: "npm test && npm run build",
        by: "m1",
        startedAt: now - 7 * minute,
        endedAt: now - 5.4 * minute,
        code: 0,
        tail: "# tests 233\n# pass 233\n# fail 0\n\n✓ built in 6.18s",
      },
    ],
    check: "npm test && npm run build",
    checkBy: "m1",
    code: {
      repository: "/work/shop",
      base: "3f9a1c2e",
      branch: `harbor/${id}`,
      shared: "/work/copies/shared",
      missing: ["data/product-photos.zip", "data/orders-2025.sql"],
      mergedAt: log.filter((event) => event.what === "merged").at(-1)?.at,
    },
    files: "/work/team-files",
    usage: [
      { provider: "claude", left: 62, atStart: 81 },
      { provider: "codex", left: 48.4, atStart: 77 },
    ],
    seq: log.length,
    rev: log.length + 40,
    seen: log.length,
    seenAt: now - minute,
  };
  const plan = log.find((event) => event.what === "plan")!;
  Object.assign(team, { plan: { seq: plan.seq, text: plan.text, at: plan.at } });
  const live: TeamChanges["live"] = Object.fromEntries(
    members.map((member) => {
      const doing = running.find(([one]) => one === member.id)?.[2];
      return [member.id, { state: member.state, ...(doing ? { doing, doingAt: now - 4000 } : {}) }];
    }),
  );
  return {
    team,
    log,
    live,
    turns,
    steps,
    code: {
      changes: codeChanges,
      members: [
        { id: "m4", changes: codeChanges.slice(2, 4) },
        { id: "m5", changes: codeChanges.slice(1, 2) },
        { id: "m6", changes: codeChanges.slice(7, 9) },
      ],
    },
    files: [
      { path: "보고서.md", size: 6_240, at: now - 6 * minute },
      { path: "results/before.csv", size: 2_110, at: now - 160 * minute },
      { path: "results/quality-2.csv", size: 18_400, at: now - 9 * minute },
      { path: "results/typo-2.csv", size: 17_900, at: now - 31 * minute },
      { path: "results/speed-after.csv", size: 4_300, at: now - 12 * minute },
    ],
    /** What `apply` answers. */
    applied: { ok: true, files: codeChanges.length } as TeamTaken,
    /** Branches that stay when it is deleted, as if its folder could not be reached. */
    left: [] as string[],
  };
}

/** The same team when it has finished. */
export function finishedTeam(options?: Parameters<typeof sampleTeam>[0]): TeamFixture {
  const fixture = sampleTeam(options);
  const { team, log, turns, steps } = fixture;
  const endedAt = team.updatedAt;
  const add = (event: Omit<Plain<TeamEvent>, "at">) =>
    log.push({ seq: log.length + 1, at: endedAt, ...event });
  for (const turn of turns)
    if (!turn.endedAt)
      Object.assign(turn, {
        endedAt: endedAt - 9 * minute,
        how: "done",
        text: turnEnds[0],
        did: { files: 2, commands: 3, reads: 6, searches: 2 },
      });
  for (const [id, list] of steps)
    steps.set(
      id,
      list.map((step) => ({ ...step, at: Math.min(step.at, endedAt) })),
    );
  const text = `검색이 평균 **0.82초에서 0.09초**로 빨라졌고, 오타나 초성으로 쳐도 찾습니다.

| 상품 5만 개 | 전 | 후 |
| --- | --- | --- |
| 평균 | 0.82초 | 0.09초 |
| 가장 느린 5% | 2.41초 | 0.14초 |
| 맞는 상품이 첫째로 나옴 | 54% | 96% |

**바뀐 것**
- 상품 이름을 두 글자씩 끊은 색인을 만들었고, 상품을 저장할 때 함께 고칩니다.
- 여섯 글자 이상인 검색어는 한 글자 오타를 봐줍니다.
- 휴대폰에서는 사진 옆에 이름이, 그 아래에 가격이 나옵니다.

**써 보려면** \`npm run search:rebuild\`를 한 번 돌린 뒤 평소처럼 켜면 됩니다. 지금 쓰는 검색 주소는 그대로입니다.

**남은 것** 결제 기록과 잇는 일은 그 표를 읽을 권한이 없어 하지 않았습니다.`;
  Object.assign(team, {
    status: "done",
    phase: "wrap",
    endedAt,
    line: "검색이 평균 0.82초에서 0.09초로 빨라졌고, 오타나 초성으로 쳐도 찾습니다.",
    members: team.members.map(
      ({
        turn: _,
        turnStartedAt: __,
        task: ___,
        waitsFor: ____,
        wakeAt: _____,
        error: ______,
        ...member
      }) => ({ ...member, state: "asleep" as const, lastAt: endedAt }),
    ),
    tasks: team.tasks.map((task) =>
      task.state === "done" || task.state === "dropped"
        ? task
        : {
            ...task,
            state: "done" as const,
            startedAt: task.startedAt || endedAt - 40 * minute,
            endedAt: endedAt - 12 * minute,
            why: undefined,
            result: taskResults[task.id] || "끝냈습니다. 시험이 모두 통과합니다.",
          },
    ),
    opinions: team.opinions.map((opinion) =>
      opinion.decidedBy
        ? opinion
        : {
            ...opinion,
            state: "kept" as const,
            decidedBy: "m1",
            decidedAt: endedAt - 15 * minute,
            decision: "잰 값이 목표 안에 있어 그대로 갑니다.",
          },
    ),
    questions: team.questions.map((question) =>
      question.state === "open"
        ? { ...question, state: "gone" as const, unanswered: true }
        : question,
    ),
    result: {
      text,
      files: ["/work/team-files/보고서.md", "/work/team-files/results/speed-after.csv"],
      at: endedAt,
      reviewed: true,
      checked: true,
      objections: [
        "여섯 글자보다 짧은 검색어의 오타는 여전히 못 찾습니다. 기록에서 전체의 4%입니다.",
      ],
    },
  });
  add({ kind: "finish", what: "proposed", who: "m1", text });
  add({
    kind: "verdict",
    what: "pass",
    who: "m3",
    text: "숫자를 표에서 다시 계산했고 모두 맞습니다. 휴대폰 화면도 390px에서 확인했습니다.",
  });
  add({ kind: "finish", what: "accepted", who: "harbor" });
  add({ kind: "state", what: "done", who: "harbor" });
  team.seq = team.seen = log.length;
  fixture.live = {};
  return fixture;
}

/** The same team before the work: five of them talk over how to do it. */
export function gatheringTeam(options?: Parameters<typeof sampleTeam>[0]): TeamFixture {
  const fixture = sampleTeam({ entries: 60, ...options });
  const { team, log } = fixture;
  const here = ["m1", "m2", "m4", "m7", "m10"];
  const until = log.findIndex((event) => event.what === "answers");
  const shift = team.updatedAt - 30_000 - log[until - 1].at;
  log.length = until - 2;
  for (const event of log) event.at += shift;
  log.splice(
    0,
    log.length,
    ...log
      .filter((event) => event.kind !== "task")
      .map((event, index) => ({ ...event, seq: index + 1 })),
  );
  Object.assign(team, {
    phase: "plan",
    line: undefined,
    createdAt: log[0].at,
    startedAt: log[0].at,
    tasks: [],
    opinions: [],
    questions: [],
    checks: [],
    code: undefined,
    members: team.members
      .filter((member) => here.includes(member.id))
      .map((member) => ({
        ...member,
        turns: 1,
        workedMs: 0,
        error: undefined,
        waitsFor: undefined,
        wakeAt: undefined,
        task: undefined,
        turn: undefined,
        turnStartedAt: undefined,
        state: ["m7", "m10"].includes(member.id) ? ("working" as const) : ("asleep" as const),
      })),
    gatherings: [
      {
        ...team.gatherings[0],
        stage: "first",
        ready: ["m2", "m4"],
        at: log.at(-1)!.at,
        endedAt: undefined,
        conclusion: undefined,
      },
    ],
    seq: log.length,
    seen: log.length,
  });
  fixture.turns.length = fixture.files.length = 0;
  fixture.live = {
    m7: { state: "working", doing: "scripts/bench-search.mjs 읽는 중" },
    m10: { state: "working", doing: "생각하는 중" },
  };
  return fixture;
}

/** A team in its first minute: only the leader, and nothing done yet. */
export function startingTeam(options?: Parameters<typeof sampleTeam>[0]): TeamFixture {
  const fixture = sampleTeam(options);
  const { team } = fixture;
  const { goal, rules, hostId, cwd, id, limits, updatedAt } = team;
  const [leader] = team.members;
  const at = updatedAt - 20_000;
  for (const name of Object.keys(team)) delete (team as unknown as Record<string, unknown>)[name];
  Object.assign(team, {
    id,
    title: "상품 검색이 너무 느리고 엉뚱한 것이 나와",
    goal,
    rules,
    hostId,
    cwd,
    access: "full",
    copies: true,
    status: "starting",
    phase: "plan",
    limits,
    createdAt: at,
    updatedAt,
    members: [
      {
        id: leader.id,
        name: leader.name,
        role: "leader",
        job: "리더",
        duty: "",
        provider: "claude",
        animal: leader.animal,
        outfit: 0,
        state: "asleep",
        place: "shared",
        cwd: "",
        turns: 0,
        workedMs: 0,
        tokens: { input: 0, cached: 0, output: 0 },
        joinedAt: at,
        addedBy: "user",
      },
    ],
    tasks: [],
    opinions: [],
    gatherings: [],
    questions: [],
    checks: [],
    usage: [],
    seq: 0,
    rev: 1,
    seen: 0,
  } satisfies Team);
  fixture.log.length = fixture.turns.length = fixture.files.length = 0;
  fixture.code = { changes: [], members: [] };
  fixture.live = {};
  return fixture;
}

function sampleSteps(turn: TeamTurn, count: number): TeamStep[] {
  const from = turn.startedAt,
    to = turn.endedAt!;
  // Only those who make something change files.
  const makes = people.find(([id]) => id === turn.member)?.[2] === "maker";
  const everything: Omit<TeamStep, "n" | "at">[] = [
    {
      kind: "think",
      text: "먼저 지금 코드가 낱말을 어떻게 나누는지 보고, 한 글자 낱말이 색인에서 빠지는 곳을 찾는다.",
    },
    { kind: "read", text: "src/search/search-products.ts" },
    { kind: "read", text: "src/search/index-table.sql" },
    { kind: "search", text: '"MATCH" · src/search' },
    { kind: "read", text: "test/search.test.ts" },
    { kind: "read", text: "src/api/search-route.ts" },
    {
      kind: "text",
      text: "한 글자 낱말은 색인에 들어 있지 않아 조건에서 통째로 사라집니다. 색인으로 먼저 줄이고, 남은 상품에서 한 글자를 비교하겠습니다.",
    },
    {
      kind: "edit",
      text: "src/search/search-products.ts · +17 −5",
      detail: diffOf("src/search/search-products.ts"),
    },
    {
      kind: "command",
      text: "npm test -- search",
      ok: false,
      detail:
        "✖ 띄어쓰기가 있는 검색어: '아이 옷' (12.4ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n  + actual - expected\n  + '아이옷장'\n  - '아이 옷'\n\n# tests 31\n# pass 30\n# fail 1",
    },
    { kind: "web", text: "sqlite.org/fts5.html" },
    { kind: "edit", text: "src/search/typo.ts · +64", detail: diffOf("src/search/typo.ts") },
    {
      kind: "command",
      text: "npm test -- search",
      ok: true,
      detail:
        Array.from({ length: 40 }, (_, n) => `✔ 검색 시험 ${n + 1} (${(n % 9) + 1}.2ms)`).join(
          "\n",
        ) + "\n\n# tests 40\n# pass 40\n# fail 0",
    },
    {
      kind: "tool",
      text: "팀에 말함",
      detail: "all\n한 글자 낱말이 섞인 검색을 고쳤습니다. '아이 옷'이 이제 맞게 나옵니다.",
    },
    {
      kind: "message",
      text: "해솔: objects: 두 글자까지 잡으면 '셔츠'에 '셔틀콕'이 나옵니다. (O3: 오타를 두 글자까지 잡자.)",
    },
    {
      kind: "message",
      text: "Harbor: The check failed. Look at the end of its output and put it right, then go on with your task.",
    },
    {
      kind: "tool",
      text: "의견에 답함",
      detail: "O3\nchanged\n여섯 글자 이상으로 줄이면 괜찮습니다. 잰 숫자를 파일로 남깁니다.",
    },
    {
      kind: "command",
      text: "node scripts/bench-search.mjs --words 40",
      ok: true,
      detail: "평균 0.083초\n가장 느린 5% 0.142초\n가장 느린 값 0.207초",
    },
  ];
  const script = everything.filter((one) => makes || one.kind !== "edit");
  return Array.from({ length: count }, (_, n) => ({
    n: n + 1,
    at: from + Math.floor(((to - from) * (n + 1)) / (count + 1)),
    // What it writes last is the outcome of the turn.
    ...(turn.text && n === count - 1
      ? { kind: "text" as const, text: turn.text }
      : script[n % script.length]),
  }));
}

/** Answers for a team as `/api/teams` does. Everything the page sent is in `calls`. */
export async function teamServer(fixture: TeamFixture, prepare?: (app: express.Express) => void) {
  const { team, log } = fixture;
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let gone = false;
  /** With `fail` set nothing the user does works. */
  const state = { fail: "" };
  const event = (entry: Plain<TeamEvent> | (Omit<Plain<TeamEvent>, "at"> & { at?: number })) => {
    log.push({ at: Date.now(), ...entry, seq: log.length + 1 } as TeamEvent);
    team.seq = log.length;
    team.rev++;
  };
  const change = (run: () => void) => {
    run();
    team.rev++;
  };
  const app = express();
  prepare?.(app);
  app.use(express.json());
  app.use("/api/teams/:id", (req, res, next) => {
    if (req.method !== "GET") calls.push({ method: req.method, path: req.path, body: req.body });
    else calls.push({ method: "GET", path: req.url });
    if (gone || req.params.id !== team.id)
      return void res.status(404).json({ error: "팀을 찾을 수 없습니다." });
    if (state.fail && req.method !== "GET") return void res.status(409).json({ error: state.fail });
    next();
  });
  const at = "/api/teams/:id";
  const answer = (res: express.Response) => res.json({ team });
  const page = (list: TeamEvent[], limit: number) => ({
    log: list.slice(-limit),
    more: list.length > limit,
  });
  app.get(`${at}/changes`, (req, res) => {
    const after = Number(req.query.after),
      rev = Number(req.query.rev);
    const fresh = after < 0 ? log.slice(-200) : log.filter((entry) => entry.seq > after);
    const changes: TeamChanges = {
      ...(rev === team.rev ? {} : { team }),
      log: fresh,
      more: (fresh[0]?.seq ?? 1) > 1,
      seq: team.seq,
      rev: team.rev,
      live: fixture.live,
    };
    res.json(changes);
  });
  app.get(`${at}/log`, (req, res) => {
    const { before, limit, member, task } = req.query;
    const list = log.filter(
      (entry) =>
        entry.seq < (before ? Number(before) : Infinity) &&
        (!member || entry.who === member || entry.to === member) &&
        (!task || entry.task === task || entry.ref === task || entry.to === task),
    );
    res.json(page(list, Number(limit) || 200));
  });
  app.get(`${at}/turns`, (req, res) => {
    res.json({
      turns: fixture.turns
        .filter((turn) => !req.query.member || turn.member === req.query.member)
        .reverse()
        .slice(0, 200),
    });
  });
  app.get(`${at}/turns/:turn`, (req, res) => {
    const turn = fixture.turns.find((one) => one.id === req.params.turn)!;
    res.json({
      turn,
      steps: (fixture.steps.get(turn.id) || []).filter(
        (one) => one.n > Number(req.query.after ?? -1),
      ),
    });
  });
  app.get(`${at}/away`, (_req, res) => void res.json(teamAway(team, log)));
  app.get(`${at}/code`, (_req, res) => void res.json(fixture.code));
  app.get(`${at}/code/diff`, (req, res) => void res.json({ diff: diffOf(String(req.query.path)) }));
  app.get(
    `${at}/files`,
    (_req, res) => void res.json({ folder: team.files, files: fixture.files }),
  );
  app.post(`${at}/seen`, (req, res) => {
    change(() =>
      Object.assign(team, { seen: Math.max(team.seen, req.body.seq), seenAt: Date.now() }),
    );
    res.json({ ok: true });
  });
  app.post(`${at}/say`, (req, res) => {
    event({ kind: "user", who: "user", to: req.body.to, text: req.body.text });
    answer(res);
  });
  app.post(`${at}/control`, (req, res) => {
    const status = (
      { pause: "paused", resume: "working", stop: "stopped", finish: "working" } as const
    )[req.body.action as "pause"];
    change(() => (team.status = status));
    event({
      kind: "state",
      who: "user",
      what: { pause: "paused", resume: "resumed", stop: "stopped", finish: "resumed" }[
        req.body.action as "pause"
      ],
    });
    answer(res);
  });
  app.post(`${at}/questions/:q`, (req, res) => {
    const question = team.questions.find((one) => one.id === req.params.q)!;
    if (question.state !== "open") return void res.status(409).json({ error: "이미 답했습니다." });
    change(() =>
      Object.assign(question, {
        state: "answered",
        answer: req.body.answer,
        answeredAt: Date.now(),
      }),
    );
    event({
      kind: "question",
      what: "answered",
      who: "user",
      ref: question.id,
      text: req.body.answer,
    });
    answer(res);
  });
  app.post(`${at}/opinions/:o`, (req, res) => {
    const opinion = team.opinions.find((one) => one.id === req.params.o)!;
    const state = req.body.keep ? "kept" : "dropped";
    change(() =>
      Object.assign(opinion, {
        state,
        decidedBy: "user",
        decidedAt: Date.now(),
        decision: req.body.why,
      }),
    );
    event({ kind: "opinion", what: state, who: "user", ref: opinion.id, why: req.body.why });
    answer(res);
  });
  app.post(`${at}/tasks`, (req, res) => {
    const task = `T${team.tasks.length + 1}`;
    change(
      () =>
        (team.tasks = [
          ...team.tasks,
          {
            id: task,
            detail: "",
            after: [],
            by: "user",
            state: "open",
            createdAt: Date.now(),
            ...req.body,
          },
        ]),
    );
    event({ kind: "task", what: "added", who: "user", ref: task, task, text: req.body.title });
    answer(res);
  });
  app.patch(`${at}/tasks/:t`, (req, res) => {
    change(
      () =>
        (team.tasks = team.tasks.map((task) =>
          task.id === req.params.t ? { ...task, ...req.body } : task,
        )),
    );
    answer(res);
  });
  app.post(`${at}/members`, (req, res) => {
    const known = team.members[0];
    change(
      () =>
        (team.members = [
          ...team.members,
          {
            ...known,
            id: `m${team.members.length + 1}`,
            name: "단비",
            state: "asleep",
            animal: "frog",
            outfit: 1,
            job: "",
            duty: "",
            turns: 0,
            ...req.body,
          },
        ]),
    );
    answer(res);
  });
  app.patch(`${at}/members/:m`, (req, res) => {
    change(
      () =>
        (team.members = team.members.map((member) =>
          member.id === req.params.m ? { ...member, ...req.body } : member,
        )),
    );
    answer(res);
  });
  app.post(`${at}/members/:m/:action`, (req, res) => {
    const state = ({ stop: "asleep", wake: "queued", dismiss: "left" } as const)[
      req.params.action as "stop"
    ];
    change(
      () =>
        (team.members = team.members.map((member) =>
          member.id === req.params.m ? { ...member, state } : member,
        )),
    );
    fixture.live = { ...fixture.live, [req.params.m]: { state } };
    answer(res);
  });
  app.post(`${at}/apply`, (_req, res) => {
    if (fixture.applied.ok) {
      change(() => (team.code = { ...team.code!, appliedAt: Date.now() }));
      event({
        kind: "merge",
        what: "applied",
        who: "user",
        text: `파일 ${fixture.applied.files}개를 내 폴더에 넣음`,
      });
    }
    res.json(fixture.applied);
  });
  app.patch(at, (req, res) => {
    const { limits, ...rest } = req.body;
    change(() =>
      Object.assign(team, rest, limits ? { limits: { ...team.limits, ...limits } } : {}),
    );
    answer(res);
  });
  app.delete(at, (_req, res) => {
    gone = true;
    res.json({ ok: true, ...(fixture.left.length ? { left: fixture.left } : {}) });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  return Object.assign(state, {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    event,
    change,
    app,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });
}
