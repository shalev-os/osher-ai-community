import unittest
from unittest.mock import patch

import server_metrics


class MetricsTest(unittest.TestCase):
    def test_only_allowlisted_rounded_aggregates(self):
        with patch("server_metrics._read", side_effect=[
            "1.26 2.56 3.80 2/700 31337",
            "MemTotal: 16384000 kB\nMemAvailable: 4096000 kB\nInactive: 1234 kB",
        ]) as read, patch("server_metrics.os.cpu_count", return_value=4):
            self.assertEqual(server_metrics.snapshot(), {
                "host_load_1m": 1.3, "host_memory_total_mib": 16000,
                "host_memory_available_mib": 3968, "host_logical_cpus": 4,
            })
            self.assertEqual([str(call.args[0]) for call in read.call_args_list],
                             ["/proc/loadavg", "/proc/meminfo"])

    def test_missing_and_malformed_values_remain_unavailable(self):
        with patch("server_metrics._read", side_effect=[
            "inf 2 3", "MemTotal: 1 kB\nMemAvailable: 2 kB",
        ]), patch("server_metrics.os.cpu_count", return_value=None):
            self.assertTrue(all(value is None for value in server_metrics.snapshot().values()))
