"""Generate a Monday-first Beijing-time schedule from successful deliveries only."""
import argparse
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3


def intervals(counts, weeks):
    tiers = [(2, 1), (1.5, 3), (1, 5), (0.5, 10), (0.2, 15), (0, 30)]
    result = []
    for i, count in enumerate(counts):
        rate = (3 * count + counts[i - 1] + counts[(i + 1) % 168]) / (5 * weeks)
        result.append(next(minutes for threshold, minutes in tiers if rate >= threshold))
    return [result[i:i + 24] for i in range(0, 168, 24)]


def generate(db, cards, start, end):
    rows = db.execute("""
        SELECT min(datetime(e.created_at, '+8 hours'))
        FROM event_logs e
        JOIN xy_orders o ON o.order_no = json_extract(e.data, '$.order_no')
                           AND o.owner_id = e.owner_id
        WHERE e.kind = 'auto_delivery' AND e.level = 'INFO'
          AND json_extract(e.data, '$.confirmed') = 1
          AND coalesce(json_extract(e.data, '$.send_status'), 'success') = 'success'
          AND coalesce(json_extract(e.data, '$.card_id'), json_extract(o.data, '$.delivery_card_id'))
              IN (SELECT value FROM json_each(?))
        GROUP BY e.owner_id, o.order_no
        HAVING min(datetime(e.created_at, '+8 hours')) >= ?
           AND min(datetime(e.created_at, '+8 hours')) < ?
    """, (json.dumps(cards), start.isoformat(), end.isoformat()))
    counts = [0] * 168
    for (stamp,) in rows:
        dt = datetime.fromisoformat(stamp)
        counts[dt.weekday() * 24 + dt.hour] += 1
    if not sum(counts):
        raise ValueError('没有符合条件的发货记录，保留原时段表')
    return counts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True, type=Path)
    parser.add_argument('--cards', required=True, type=int, nargs='+')
    today = datetime.now(timezone(timedelta(hours=8))).date()
    parser.add_argument('--end', type=date.fromisoformat, default=today - timedelta(days=today.weekday()))
    parser.add_argument('--weeks', type=int, default=5)
    parser.add_argument('--out', type=Path, default=Path('.stock-local'))
    args = parser.parse_args()
    if args.end.weekday() or args.weeks < 1 or args.end > today:
        parser.error('截止日必须是已到达的周一，周数必须为正')
    start = args.end - timedelta(weeks=args.weeks)
    with sqlite3.connect(args.db.resolve().as_uri() + '?mode=ro', uri=True) as db:
        counts = generate(db, args.cards, start, args.end)
    table = intervals(counts, args.weeks)
    args.out.mkdir(parents=True, exist_ok=True)
    lines = ['# 每周卡券整理时段表', '',
             f'北京时间 {start} 至 {args.end - timedelta(days=1)}，按订单去重，共 {sum(counts)} 笔已确认自动发货。', '',
             '按每小时平均发货量划分。当前小时权重 60%，前后各 20%。达到 2、1.5、1、0.5、0.2 单时分别每 1、3、5、10、15 分钟整理一次，低于 0.2 单每 30 分钟一次。', '',
             '| 时段 | 周一 | 周二 | 周三 | 周四 | 周五 | 周六 | 周日 |', '|---|---|---|---|---|---|---|---|']
    for h in range(24):
        cells = [f'{table[d][h]} 分 · {counts[d*24+h]} 单' for d in range(7)]
        lines.append(f'| {h:02}:00–{h+1:02}:00 | ' + ' | '.join(cells) + ' |')
    lines.append('| 合计 | ' + ' | '.join(f'{sum(counts[i:i+24])} 单' for i in range(0,168,24)) + ' |')
    (args.out / 'schedule.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    (args.out / 'schedule.json').write_text(json.dumps(table) + '\n', encoding='utf-8')
    print(sum(counts), 'orders')
    for d, row in enumerate(table):
        print(d + 1, 'peak hours:', [i for i, v in enumerate(row) if v == 1], 'runs:', sum(60 // v for v in row))


if __name__ == '__main__':
    main()
