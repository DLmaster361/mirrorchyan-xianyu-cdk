import sqlite3
import unittest
from datetime import date
from schedule import generate, intervals


class ScheduleTests(unittest.TestCase):
    def test_filter_and_timezone(self):
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE event_logs (owner_id, created_at, kind, level, data);
            CREATE TABLE xy_orders (owner_id, order_no, data);
            INSERT INTO xy_orders VALUES (1,'a','{}'),(1,'b','{"delivery_card_id":7}'),
                (1,'c','{"delivery_card_id":8}'),(2,'a','{"delivery_card_id":7}');
            INSERT INTO event_logs VALUES
                (1,'2026-12-06 16:00:00','auto_delivery','INFO','{"order_no":"a","confirmed":true,"card_id":7}'),
                (1,'2026-12-06 16:01:00','auto_delivery','INFO','{"order_no":"a","confirmed":true,"card_id":7}'),
                (1,'2026-12-13 15:59:59','auto_delivery','INFO','{"order_no":"b","confirmed":true,"send_status":"success"}'),
                (1,'2026-12-12 10:00:00','auto_delivery','INFO','{"order_no":"c","confirmed":true}'),
                (2,'2026-12-07 10:00:00','auto_delivery','ERROR','{"order_no":"a","confirmed":true}'),
                (2,'2026-12-08 10:00:00','auto_delivery','INFO','{"order_no":"a","confirmed":false}'),
                (2,'2026-12-09 10:00:00','auto_delivery','INFO','{"order_no":"a","confirmed":true,"send_status":"failed"}'),
                (2,'2026-12-13 16:00:00','auto_delivery','INFO','{"order_no":"a","confirmed":true}');
        """)
        counts = generate(db, [7], date(2026, 12, 7), date(2026, 12, 14))
        self.assertEqual(counts, [1] + [0] * 166 + [1])

    def test_intervals_and_week_wrap(self):
        counts = [0] * 168
        counts[167] = 20
        table = intervals(counts, 5)
        self.assertEqual(table[6][23], 1)
        self.assertEqual(table[0][0], 10)
        self.assertEqual(table[0][1], 30)


if __name__ == '__main__':
    unittest.main()
