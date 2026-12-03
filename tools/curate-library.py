"""Curate public book metadata from the inspected local extraction."""
import json
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
source = json.loads((ROOT / 'output/library-extracted.json').read_text(encoding='utf-8'))
catalog = {
 '自控力': ('自控力', '认识意志力，练习与自己相处', ['自我成长', '心理学'], '从注意力、冲动与习惯入手，理解意志力如何影响日常选择。'),
 '“错误”的行为': ('“错误”的行为', '行为经济学的形成', ['认知与决策', '经济学'], '当真实的人做出选择，经济学中的理性假设会遇到什么挑战？'),
 '人邮个人成长系列': ('认知觉醒与大脑训练', '人邮个人成长系列 · 套装 8 册', ['自我成长', '认知与决策'], '围绕认知、记忆、思维模型与实践方法的一组个人成长读物。'),
 '不确定状况下的判断': ('不确定状况下的判断', '启发式和偏差', ['认知与决策', '心理学'], '我们如何在信息不完整时做判断，又会被哪些直觉与偏差影响。'),
 '义务教育': ('地理 · 七年级上册', '义务教育教科书', ['自然与科学'], '从地球与地图开始，重新认识我们生活的世界。'),
 '亲密关系': ('亲密关系', '第 6 版', ['关系与沟通', '心理学'], '从相识与吸引，到沟通、冲突和依恋，系统理解人与人的亲密联系。'),
 '人性的弱点': ('人性的弱点', '', ['关系与沟通', '自我成长'], '围绕倾听、理解与人际交往，讨论日常关系中的相处方式。'),
 '作家榜经典': ('乌合之众', '作家榜经典', ['社会心理', '心理学'], '个体走进群体之后，情绪、信念与判断会发生怎样的变化。'),
 '决策与判断': ('决策与判断', '', ['认知与决策', '心理学'], '借助实验与日常情境，认识判断、选择和风险认知中的规律。'),
 '动物本能': ('动物本能', '透过生物学看我们是谁', ['自然与科学', '心理学'], '从灵长类动物与神经生物学出发，观察人类行为的生物学线索。'),
 '命定': ('命定', '没有自由意志的科学', ['自然与科学', '心理学'], '从生物学与环境的交织出发，追问行为、选择与自由意志。'),
 '塞利格曼': ('塞利格曼幸福启示录', '套装 6 册', ['自我成长', '心理学'], '围绕积极心理学、幸福与个人成长的一组作品。'),
 '存在主义心理治疗': ('存在主义心理治疗', '', ['心理治疗', '哲学'], '把死亡、自由、孤独与意义这些存在议题带入心理治疗的讨论。'),
 '少有人走的路1': ('少有人走的路', '心智成熟的旅程 · 第 1 册', ['自我成长', '心理学'], '面对生活的困难，讨论自律、爱与心智成熟。'),
 '少有人走的路(': ('少有人走的路', '1—8 册合集', ['自我成长', '心理学'], '围绕自我理解、关系与成长的系列读物。'),
 '影响力': ('影响力', '经典版', ['社会心理', '关系与沟通'], '理解说服与顺从背后的心理机制，也练习识别日常生活中的影响。'),
 '心理学导论': ('心理学导论', '人格、社会与异常心理学 · 下册 · 第 9 版', ['心理学', '社会心理'], '以人格、社会和异常心理学为线索，建立理解心理现象的基础。'),
 '态度改变': ('态度改变与社会影响', '', ['社会心理', '关系与沟通'], '从社会心理学的视角，探讨态度如何形成、改变并影响行为。'),
 '思考,': ('思考，快与慢', '', ['认知与决策', '心理学'], '从快速直觉与缓慢思考出发，认识人类判断中的偏差与局限。'),
 '思考，': ('思考，快与慢', '第二版', ['认知与决策', '心理学'], '重新审视直觉、判断与决策，以及我们对自身理性的理解。'),
 '投资最重要': ('投资最重要的事', '全新升级版', ['经济学', '认知与决策'], '围绕风险、周期与投资判断，讨论投资中需要反复思考的问题。'),
 '改变心理': ('改变心理学的 40 项研究', '', ['心理学'], '沿着重要心理学研究，认识实验如何改变我们对行为与心智的理解。'),
 '时间简史': ('时间简史', '插图版', ['自然与科学'], '从宇宙、时空到黑洞，接近现代物理对世界提出的问题。'),
 '煤气灯': ('煤气灯效应', '', ['关系与沟通', '心理学'], '识别关系中让人反复怀疑自身感受和判断的情感操控。'),
 '爱的艺术': ('爱的艺术', '', ['关系与沟通', '哲学'], '把爱作为一种需要理解与练习的能力，而不只是一种感受。'),
 '红书': ('红书', '', ['心理学', '哲学'], '走近荣格的内在探索，阅读象征、想象与自我经验。'),
 '给心理': ('给心理治疗师的礼物', '给新一代治疗师及其病人的公开信', ['心理治疗', '关系与沟通'], '以一封封面向治疗师与来访者的公开信，讨论治疗关系与实践。'),
 '自卑': ('自卑与超越', '完整全译本', ['自我成长', '心理学'], '从自卑、补偿与生活目标出发，理解个体如何面对自己的处境。'),
 '行为：': ('行为', '暴力、竞争、利他，人类行为背后的生物学', ['自然与科学', '心理学'], '将神经、激素、成长与文化放在一起，理解人为什么会这样行动。'),
 '被讨厌': ('被讨厌的勇气', '', ['自我成长', '哲学'], '通过对话接近阿德勒心理学，讨论关系、自由与自己的生活。'),
 '认知行为': ('认知行为疗法入门', '', ['心理治疗', '心理学'], '建立认知、情绪与行为之间的联系，认识认知行为疗法的基本方法。'),
 '逃避': ('逃避自由', '', ['社会心理', '哲学'], '追问人在获得自由之后，为何仍可能寻找依附并逃避独立。'),
 '非暴力': ('非暴力沟通', '', ['关系与沟通', '自我成长'], '把观察、感受、需要与请求放进沟通中，练习更清楚地表达和倾听。'),
}
existing_file = ROOT / 'data/media.json'
existing = {item['id']: item for item in json.loads(existing_file.read_text(encoding='utf-8'))['items']} if existing_file.exists() else {}
items = []
seen = set()
for item in source['items']:
    matched = next((value for key, value in catalog.items() if item['title'].startswith(key)), None)
    if matched:
        title, subtitle, tags, summary = matched
        item.update(title=title, subtitle=subtitle, tags=tags, summary=summary)
        item['metadataSource'] += '；简介为本站导读整理'
    if item['title'] == '给心理治疗师的礼物': item['creator'] = '欧文·亚隆'
    if item['title'] == '被讨厌的勇气': item['creator'] = '岸见一郎 / 古贺史健'
    cover_file = ROOT / 'public' / item.get('cover', '').lstrip('/')
    signature = (item['title'], item.get('subtitle', ''), hashlib.sha256(cover_file.read_bytes()).hexdigest() if cover_file.is_file() else item['id'])
    if signature in seen: continue
    seen.add(signature)
    for field in ['summary', 'status', 'review', 'score', 'date', 'spoiler', 'sourceUrl', 'reviewUrl']:
        if field in existing.get(item['id'], {}): item[field] = existing[item['id']][field]
    items.append(item)
extracted_ids = {item['id'] for item in source['items']}
items.extend(item for key, item in existing.items() if key not in extracted_ids)
order = ['思考，快与慢', '非暴力沟通', '自控力', '亲密关系', '被讨厌的勇气', '存在主义心理治疗', '影响力', '爱的艺术', '时间简史', '命定', '自卑与超越', '逃避自由']
items.sort(key=lambda item: (order.index(item['title']) if item['title'] in order else len(order), item['title'], 0 if item.get('subtitle') == '第二版' else 1))
primary, editions, titles = [], [], set()
for item in items:
    if item['title'] in titles: editions.append(item)
    else: primary.append(item)
    titles.add(item['title'])
items = primary + editions
(ROOT / 'data/media.json').write_text(json.dumps({'items': items}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'publishedMetadata': len(items), 'withCovers': sum(bool(item.get('cover')) for item in items), 'allUnmarked': all(item['status'] == 'unmarked' and 'score' not in item and 'review' not in item for item in items)}, ensure_ascii=False))
