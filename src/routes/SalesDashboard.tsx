import { Component, For, Show, createMemo, createSignal, onMount } from 'solid-js';
import { useNavigate } from '@solidjs/router';
import { useOrder } from '@/composables/useOrder';
import { isAdmin } from '@/store/auth';
import { formatCurrency } from '@/lib/utils';
import { supabase } from '@/lib/supabase';
import type { JobOrder, OrderItem } from '@/lib/types';

const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const itemName = (item: OrderItem): string =>
  typeof item.service === 'string' ? item.service : item.service?.service_name || '-';

interface ItemStat {
  name: string;
  lines: number;
  qty: number;
  total: number;
}

interface CustomerStat {
  name: string;
  jobs: number;
  total: number;
  topItem?: ItemStat;
}

// รวมยอดรายการสินค้าตามชื่อบริการ เรียงจากมูลค่ามากไปน้อย
const sumItems = (jobs: JobOrder[]): ItemStat[] => {
  const map = new Map<string, ItemStat>();
  for (const job of jobs) {
    for (const item of job.items || []) {
      const name = itemName(item);
      const s = map.get(name) || { name, lines: 0, qty: 0, total: 0 };
      s.lines += 1;
      s.qty += Number(item.qty) || 0;
      s.total += Number(item.total) || 0;
      map.set(name, s);
    }
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
};

interface RentalRow {
  start_at: string;
  total_price: number;
  customer_name: string;
  days: number;
  items: { name: string; total: number }[];
}

interface MonthRow {
  name: string;
  qty: number[];
  total: number[];
}

interface CustomerMonthRow {
  name: string;
  total: number[];
  sum: number;
  lines: (MonthRow & { qtySum: number; totalSum: number; unit: string })[];
}

const SalesDashboard: Component = () => {
  const navigate = useNavigate();
  const order = useOrder();
  const [year, setYear] = createSignal<number | null>(null);
  const [month, setMonth] = createSignal<number | null>(null);
  // ยอดเงินทุกตัวด้านล่างเป็นค่าที่เซิร์ฟเวอร์คำนวณและเก็บไว้ตอนบันทึก หน้านี้แค่รวมยอด
  const [rentals, setRentals] = createSignal<RentalRow[]>([]);
  const [materialOut, setMaterialOut] = createSignal<{ date: string; cost: number }[]>([]);
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set());
  const toggleCustomer = (name: string) => {
    const next = new Set(expanded());
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setExpanded(next);
  };

  onMount(async () => {
    if (!isAdmin()) return;
    order.fetchHistory();
    const [r, l] = await Promise.all([
      supabase
        .from('crs_rentals')
        .select('start_at, total_price, customer_name, billed_qty, crs_rental_items(asset_name, line_total)')
        .neq('status', 'cancelled'),
      supabase.from('crs_material_logs').select('action_date, created_at, cost_amount').eq('action_type', 'OUT'),
    ]);
    if (r.error || l.error) console.error(r.error || l.error);
    setRentals(
      (r.data || []).map((x) => ({
        start_at: x.start_at,
        total_price: Number(x.total_price) || 0,
        customer_name: x.customer_name?.trim() || '-',
        days: Number(x.billed_qty) || 0,
        items: (x.crs_rental_items || []).map((i: { asset_name: string; line_total: number }) => ({
          name: i.asset_name,
          total: Number(i.line_total) || 0,
        })),
      }))
    );
    setMaterialOut(
      (l.data || []).map((x) => ({ date: x.action_date || x.created_at, cost: Number(x.cost_amount) || 0 }))
    );
  });

  // ไม่นับงานที่ยกเลิก
  const activeJobs = createMemo(() =>
    order.state.jobHistory.filter((j) => j.status !== 'cancelled' && j.created_at)
  );

  const years = createMemo(() =>
    [
      ...new Set([
        ...activeJobs().map((j) => new Date(j.created_at!).getFullYear()),
        ...rentals().map((r) => new Date(r.start_at).getFullYear()),
      ]),
    ].sort((a, b) => b - a)
  );

  const jobs = createMemo(() =>
    activeJobs().filter((j) => {
      const d = new Date(j.created_at!);
      if (year() !== null && d.getFullYear() !== year()) return false;
      if (month() !== null && d.getMonth() !== month()) return false;
      return true;
    })
  );

  const totalValue = createMemo(() => jobs().reduce((sum, j) => sum + (Number(j.total_price) || 0), 0));

  const items = createMemo(() => sumItems(jobs()));

  // ชื่อลูกค้าบอกสาขาอยู่แล้ว เช่น "... (สาขาพาน)" จึงจัดกลุ่มตามชื่อลูกค้า
  const customers = createMemo<CustomerStat[]>(() => {
    const map = new Map<string, JobOrder[]>();
    for (const job of jobs()) {
      const name = job.customer_name?.trim() || '-';
      map.set(name, [...(map.get(name) || []), job]);
    }
    return [...map.entries()]
      .map(([name, list]) => ({
        name,
        jobs: list.length,
        total: list.reduce((sum, j) => sum + (Number(j.total_price) || 0), 0),
        topItem: sumItems(list)[0],
      }))
      .sort((a, b) => b.total - a.total);
  });

  // ตารางรายเดือน: ใช้ปีที่เลือก (ถ้า "ทุกปี" ใช้ปีล่าสุด) ไม่สนตัวกรองเดือน
  const tableYear = createMemo(() => year() ?? years()[0] ?? null);

  const monthly = createMemo(() => {
    const y = tableYear();
    const rows = new Map<string, { name: string; qty: number[]; total: number[] }>();
    const monthTotal = Array(12).fill(0) as number[];
    if (y === null) return { rows: [], monthTotal };
    for (const job of activeJobs()) {
      const d = new Date(job.created_at!);
      if (d.getFullYear() !== y) continue;
      const m = d.getMonth();
      for (const item of job.items || []) {
        const name = itemName(item);
        const r = rows.get(name) || { name, qty: Array(12).fill(0), total: Array(12).fill(0) };
        r.qty[m] += Number(item.qty) || 0;
        r.total[m] += Number(item.total) || 0;
        rows.set(name, r);
      }
      monthTotal[m] += Number(job.total_price) || 0;
    }
    const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
    return {
      rows: [...rows.values()]
        .map((r) => ({ ...r, qtySum: sum(r.qty), totalSum: sum(r.total) }))
        .sort((a, b) => b.totalSum - a.totalSum),
      monthTotal,
    };
  });

  // รวมยอดรายเดือนของปีในตาราง: ค่าเช่านับตามวันเริ่มเช่า, ต้นทุนวัสดุนับตามวันที่เบิก
  const byMonth = <T,>(list: T[], date: (x: T) => string, value: (x: T) => number) => {
    const out = Array(12).fill(0) as number[];
    for (const x of list) {
      const d = new Date(date(x));
      if (d.getFullYear() === tableYear()) out[d.getMonth()] += value(x);
    }
    return out;
  };
  const rentalByMonth = createMemo(() => byMonth(rentals(), (r) => r.start_at, (r) => r.total_price));
  const costByMonth = createMemo(() => byMonth(materialOut(), (l) => l.date, (l) => l.cost));

  const summaryRows = createMemo(() => {
    const job = monthly().monthTotal;
    const rent = rentalByMonth();
    const cost = costByMonth();
    const income = job.map((v, i) => v + rent[i]);
    return [
      { label: 'รายได้งานสั่งทำ', values: job, cls: '' },
      { label: 'รายได้ค่าเช่า', values: rent, cls: '' },
      { label: 'รวมรายได้', values: income, cls: 'text-green-700' },
      { label: 'ต้นทุนวัสดุที่เบิก', values: cost, cls: 'text-red-600' },
      { label: 'รายได้ − ต้นทุนวัสดุ', values: income.map((v, i) => v - cost[i]), cls: 'text-sky-900' },
    ];
  });

  // ลูกค้า x เดือน: ยอดใบสั่งงาน + ใบเช่า ของปีในตาราง กดแถวเพื่อดูว่าสั่งอะไรบ้าง
  const customerMonthly = createMemo<CustomerMonthRow[]>(() => {
    const y = tableYear();
    if (y === null) return [];
    const map = new Map<string, { total: number[]; lines: Map<string, MonthRow & { unit: string }> }>();
    const customer = (name: string) => {
      const c = map.get(name) || { total: Array(12).fill(0), lines: new Map() };
      map.set(name, c);
      return c;
    };
    const addLine = (c: ReturnType<typeof customer>, name: string, unit: string, m: number, qty: number, total: number) => {
      const l = c.lines.get(name) || { name, unit, qty: Array(12).fill(0), total: Array(12).fill(0) };
      l.qty[m] += qty;
      l.total[m] += total;
      c.lines.set(name, l);
    };

    for (const job of activeJobs()) {
      const d = new Date(job.created_at!);
      if (d.getFullYear() !== y) continue;
      const m = d.getMonth();
      const c = customer(job.customer_name?.trim() || '-');
      c.total[m] += Number(job.total_price) || 0;
      for (const item of job.items || []) {
        addLine(c, itemName(item), 'ชิ้น', m, Number(item.qty) || 0, Number(item.total) || 0);
      }
    }
    for (const r of rentals()) {
      const d = new Date(r.start_at);
      if (d.getFullYear() !== y) continue;
      const m = d.getMonth();
      const c = customer(r.customer_name);
      c.total[m] += r.total_price;
      for (const i of r.items) addLine(c, `🎪 เช่า: ${i.name}`, 'วัน', m, r.days, i.total);
    }

    const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
    return [...map.entries()]
      .map(([name, c]) => ({
        name,
        total: c.total,
        sum: sum(c.total),
        lines: [...c.lines.values()]
          .map((l) => ({ ...l, qtySum: sum(l.qty), totalSum: sum(l.total) }))
          .sort((a, b) => b.totalSum - a.totalSum),
      }))
      .sort((a, b) => b.sum - a.sum);
  });

  const maxCustomerCell = createMemo(() => Math.max(0, ...customerMonthly().flatMap((c) => c.total)));
  const customerHeat = (v: number) =>
    v > 0 && maxCustomerCell() > 0
      ? { 'background-color': `rgba(168, 85, 247, ${0.08 + 0.55 * (v / maxCustomerCell())})` }
      : {};

  // heatmap: ความเข้มของช่องตามมูลค่า เทียบกับช่องที่มูลค่าสูงสุดในตาราง
  const maxCell = createMemo(() => Math.max(0, ...monthly().rows.flatMap((r) => r.total)));
  const heat = (v: number) =>
    v > 0 && maxCell() > 0 ? { 'background-color': `rgba(14, 165, 233, ${0.08 + 0.62 * (v / maxCell())})` } : {};

  const baht = (v: number) => formatCurrency(Math.round(v * 100) / 100);

  const pct = (value: number) => (totalValue() > 0 ? (value / totalValue()) * 100 : 0);

  const periodLabel = () => {
    if (year() === null) return 'ทั้งหมด';
    const y = `${year()! + 543}`;
    return month() === null ? `ปี ${y}` : `${MONTHS[month()!]} ${y}`;
  };

  return (
    <div class="container mx-auto p-4">
      <button onClick={() => navigate('/')} class="mb-4 text-gray-500 hover:text-gray-800 flex items-center gap-1">
        ← กลับหน้าหลัก
      </button>

      <Show when={isAdmin()} fallback={<div class="text-center text-gray-400 py-12">หน้านี้สำหรับแอดมินเท่านั้น</div>}>
        <div class="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
          <h2 class="text-2xl font-bold flex items-center gap-2">📈 แดชบอร์ดยอดสั่งงาน</h2>

          <div class="flex gap-2 bg-white p-2 rounded shadow-sm border">
            <select
              class="py-2 px-3 border rounded-md bg-white cursor-pointer"
              value={year() ?? ''}
              onChange={(e) => {
                const v = e.currentTarget.value;
                setYear(v ? Number(v) : null);
                if (!v) setMonth(null);
              }}
            >
              <option value="">ทุกปี</option>
              <For each={years()}>{(y) => <option value={y}>{y + 543}</option>}</For>
            </select>
            <select
              class="py-2 px-3 border rounded-md bg-white cursor-pointer disabled:bg-gray-100 disabled:cursor-not-allowed"
              value={month() ?? ''}
              disabled={year() === null}
              onChange={(e) => {
                const v = e.currentTarget.value;
                setMonth(v ? Number(v) : null);
              }}
            >
              <option value="">ทุกเดือน</option>
              <For each={MONTHS}>{(m, i) => <option value={i()}>{m}</option>}</For>
            </select>
          </div>
        </div>

        {/* Summary Cards */}
        <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <div class="bg-white rounded-lg shadow p-4 text-center">
            <div class="text-3xl font-bold text-blue-600">{jobs().length}</div>
            <div class="text-sm text-gray-500">ใบสั่งงาน ({periodLabel()})</div>
          </div>
          <div class="bg-white rounded-lg shadow p-4 text-center">
            <div class="text-2xl font-bold text-green-600">{formatCurrency(totalValue())}</div>
            <div class="text-sm text-gray-500">มูลค่ารวม (บาท)</div>
          </div>
          <div class="bg-white rounded-lg shadow p-4 text-center">
            <div class="text-lg font-bold text-purple-600 truncate" title={customers()[0]?.name}>
              {customers()[0]?.name || '-'}
            </div>
            <div class="text-sm text-gray-500">ลูกค้า/สาขาที่สั่งมากสุด</div>
          </div>
          <div class="bg-white rounded-lg shadow p-4 text-center">
            <div class="text-lg font-bold text-orange-600 truncate" title={items()[0]?.name}>
              {items()[0]?.name || '-'}
            </div>
            <div class="text-sm text-gray-500">สินค้าที่ขายได้มากสุด</div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* By Customer / Branch */}
          <div class="bg-white rounded-lg shadow overflow-hidden">
            <div class="bg-purple-50 px-4 py-3 border-b border-purple-200">
              <h3 class="font-bold text-purple-800">🏢 ยอดสั่งแยกตามลูกค้า / สาขา</h3>
            </div>
            <div class="divide-y">
              <Show when={customers().length === 0}>
                <div class="p-4 text-center text-gray-500">ไม่มีข้อมูล</div>
              </Show>
              <For each={customers()}>
                {(c, idx) => (
                  <div class="p-3 hover:bg-gray-50">
                    <div class="flex justify-between items-start gap-3">
                      <div class="flex items-start gap-3 min-w-0">
                        <span class="bg-purple-100 text-purple-700 w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-bold">
                          {idx() + 1}
                        </span>
                        <div class="min-w-0">
                          <div class="font-medium">{c.name}</div>
                          <div class="text-xs text-gray-500">
                            {c.jobs} ใบ
                            <Show when={c.topItem}>
                              {' • '}สั่งมากสุด: <span class="text-gray-700">{c.topItem!.name}</span> (
                              {formatCurrency(c.topItem!.total)})
                            </Show>
                          </div>
                        </div>
                      </div>
                      <div class="text-right shrink-0">
                        <div class="font-bold text-purple-600">{formatCurrency(c.total)}</div>
                        <div class="text-xs text-gray-400">{pct(c.total).toFixed(1)}%</div>
                      </div>
                    </div>
                    <div class="mt-2 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div class="h-full bg-purple-400 rounded-full" style={{ width: `${pct(c.total)}%` }} />
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>

          {/* By Item */}
          <div class="bg-white rounded-lg shadow overflow-hidden">
            <div class="bg-orange-50 px-4 py-3 border-b border-orange-200">
              <h3 class="font-bold text-orange-800">📦 ยอดขายแยกตามสินค้า / บริการ</h3>
            </div>
            <div class="divide-y max-h-[40rem] overflow-y-auto">
              <Show when={items().length === 0}>
                <div class="p-4 text-center text-gray-500">ไม่มีข้อมูล</div>
              </Show>
              <For each={items()}>
                {(it, idx) => (
                  <div class="p-3 hover:bg-gray-50">
                    <div class="flex justify-between items-start gap-3">
                      <div class="flex items-start gap-3 min-w-0">
                        <span class="bg-orange-100 text-orange-700 w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-bold">
                          {idx() + 1}
                        </span>
                        <div class="min-w-0">
                          <div class="font-medium">{it.name}</div>
                          <div class="text-xs text-gray-500">
                            {it.lines} รายการ • {it.qty.toLocaleString('th-TH')} ชิ้น
                          </div>
                        </div>
                      </div>
                      <div class="text-right shrink-0">
                        <div class="font-bold text-orange-600">{formatCurrency(it.total)}</div>
                        <div class="text-xs text-gray-400">{pct(it.total).toFixed(1)}%</div>
                      </div>
                    </div>
                    <div class="mt-2 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div class="h-full bg-orange-400 rounded-full" style={{ width: `${pct(it.total)}%` }} />
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>

        {/* Product x Month */}
        <Show when={tableYear() !== null}>
          <div class="bg-white rounded-lg shadow overflow-hidden mt-6">
            <div class="bg-sky-50 px-4 py-3 border-b border-sky-200">
              <h3 class="font-bold text-sky-800">📅 ผลิตอะไรไปบ้าง รายเดือน — ปี {tableYear()! + 543}</h3>
              <p class="text-xs text-gray-500">ตัวบน = จำนวนชิ้น, ตัวล่าง = มูลค่า (บาท) • สียิ่งเข้ม = มูลค่ายิ่งสูง</p>
            </div>
            <div class="overflow-x-auto">
              <table class="min-w-full text-sm">
                <thead class="bg-gray-50 text-gray-600">
                  <tr>
                    <th class="sticky left-0 bg-gray-50 px-3 py-2 text-left font-semibold">สินค้า / บริการ</th>
                    <For each={MONTHS}>{(m) => <th class="px-3 py-2 text-right font-semibold whitespace-nowrap">{m}</th>}</For>
                    <th class="px-3 py-2 text-right font-semibold bg-gray-100">รวม</th>
                  </tr>
                </thead>
                <tbody class="divide-y">
                  <Show when={monthly().rows.length === 0}>
                    <tr>
                      <td colSpan={14} class="p-4 text-center text-gray-500">ไม่มีข้อมูล</td>
                    </tr>
                  </Show>
                  <For each={monthly().rows}>
                    {(r) => (
                      <tr class="hover:bg-gray-50">
                        <td class="sticky left-0 bg-white px-3 py-2 font-medium min-w-[10rem]">{r.name}</td>
                        <For each={r.qty}>
                          {(q, i) => (
                            <td class="px-3 py-2 text-right whitespace-nowrap" style={heat(r.total[i()])}>
                              <Show when={q || r.total[i()]} fallback={<span class="text-gray-300">-</span>}>
                                <div>{q.toLocaleString('th-TH')}</div>
                                <div class="text-xs text-gray-600">{formatCurrency(r.total[i()])}</div>
                              </Show>
                            </td>
                          )}
                        </For>
                        <td class="px-3 py-2 text-right whitespace-nowrap bg-gray-50 font-semibold">
                          <div>{r.qtySum.toLocaleString('th-TH')}</div>
                          <div class="text-xs text-gray-500">{formatCurrency(r.totalSum)}</div>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
                <tfoot class="bg-sky-50 font-bold text-sky-800 border-t-2 border-sky-200 divide-y divide-sky-100">
                  <For each={summaryRows()}>
                    {(row) => (
                      <tr class={row.cls}>
                        <td class="sticky left-0 bg-sky-50 px-3 py-2 whitespace-nowrap">{row.label} (บาท)</td>
                        <For each={row.values}>
                          {(t) => <td class="px-3 py-2 text-right whitespace-nowrap">{t ? baht(t) : '-'}</td>}
                        </For>
                        <td class="px-3 py-2 text-right whitespace-nowrap bg-sky-100">
                          {baht(row.values.reduce((s, v) => s + v, 0))}
                        </td>
                      </tr>
                    )}
                  </For>
                </tfoot>
              </table>
            </div>
          </div>
        </Show>

        {/* Customer x Month */}
        <Show when={tableYear() !== null}>
          <div class="bg-white rounded-lg shadow overflow-hidden mt-6">
            <div class="bg-purple-50 px-4 py-3 border-b border-purple-200">
              <h3 class="font-bold text-purple-800">🏢 ลูกค้าสั่งอะไรบ้าง รายเดือน — ปี {tableYear()! + 543}</h3>
              <p class="text-xs text-gray-500">
                ยอดรวมใบสั่งงาน + ใบเช่า (บาท) • กดชื่อลูกค้าเพื่อดูรายการ • สียิ่งเข้ม = ยอดยิ่งสูง
              </p>
            </div>
            <div class="overflow-x-auto">
              <table class="min-w-full text-sm">
                <thead class="bg-gray-50 text-gray-600">
                  <tr>
                    <th class="sticky left-0 bg-gray-50 px-3 py-2 text-left font-semibold">ลูกค้า / สาขา</th>
                    <For each={MONTHS}>{(m) => <th class="px-3 py-2 text-right font-semibold whitespace-nowrap">{m}</th>}</For>
                    <th class="px-3 py-2 text-right font-semibold bg-gray-100">รวม</th>
                  </tr>
                </thead>
                <tbody class="divide-y">
                  <Show when={customerMonthly().length === 0}>
                    <tr>
                      <td colSpan={14} class="p-4 text-center text-gray-500">ไม่มีข้อมูล</td>
                    </tr>
                  </Show>
                  <For each={customerMonthly()}>
                    {(c) => (
                      <>
                        <tr class="hover:bg-gray-50 cursor-pointer" onClick={() => toggleCustomer(c.name)}>
                          <td class="sticky left-0 bg-white px-3 py-2 font-medium min-w-[12rem]">
                            <span class="text-gray-400 mr-1">{expanded().has(c.name) ? '▾' : '▸'}</span>
                            {c.name}
                          </td>
                          <For each={c.total}>
                            {(t) => (
                              <td class="px-3 py-2 text-right whitespace-nowrap" style={customerHeat(t)}>
                                {t ? formatCurrency(t) : <span class="text-gray-300">-</span>}
                              </td>
                            )}
                          </For>
                          <td class="px-3 py-2 text-right whitespace-nowrap bg-gray-50 font-semibold">
                            {formatCurrency(c.sum)}
                          </td>
                        </tr>
                        <Show when={expanded().has(c.name)}>
                          <For each={c.lines}>
                            {(l) => (
                              <tr class="bg-purple-50/40 text-xs">
                                <td class="sticky left-0 bg-purple-50 pl-8 pr-3 py-1.5 text-gray-700">{l.name}</td>
                                <For each={l.qty}>
                                  {(q, i) => (
                                    <td class="px-3 py-1.5 text-right whitespace-nowrap">
                                      <Show when={q || l.total[i()]} fallback={<span class="text-gray-300">-</span>}>
                                        <div>
                                          {q.toLocaleString('th-TH')} {l.unit}
                                        </div>
                                        <div class="text-gray-500">{formatCurrency(l.total[i()])}</div>
                                      </Show>
                                    </td>
                                  )}
                                </For>
                                <td class="px-3 py-1.5 text-right whitespace-nowrap bg-gray-50">
                                  <div>
                                    {l.qtySum.toLocaleString('th-TH')} {l.unit}
                                  </div>
                                  <div class="text-gray-500">{formatCurrency(l.totalSum)}</div>
                                </td>
                              </tr>
                            )}
                          </For>
                        </Show>
                      </>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </div>
        </Show>

        <p class="text-xs text-gray-400 mt-4">
          * ไม่นับใบสั่งงาน/ใบเช่าที่ยกเลิก • ค่าเช่าไม่รวมค่าเสียหาย • ต้นทุนวัสดุ = จำนวนที่เบิก × ราคาทุน ณ วันเบิก
        </p>
      </Show>
    </div>
  );
};

export default SalesDashboard;
