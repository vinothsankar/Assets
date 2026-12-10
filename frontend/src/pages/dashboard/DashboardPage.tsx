import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Bell, Download, Plus, Undo2, UserPlus, ClipboardList } from 'lucide-react';
import { usePermission } from '@/auth/AuthProvider';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/format';
import { toast } from '@/lib/toast';
import { useDismiss, useMarkRead } from '@/pages/notifications/api';
import { useDashboard, type DashboardData } from './api';

const COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed', '#0891b2', '#6b7280'];

/* ---------- quick actions ---------- */

const ACTIONS = [
  { label: 'Add New Asset', to: '/assets/new', permission: 'assets.create', icon: Plus },
  { label: 'Add Employee', to: '/employees/new', permission: 'employees.create', icon: UserPlus },
  { label: 'Assign Asset', to: '/assignments', permission: 'assignments.create', icon: ClipboardList },
  { label: 'Return Asset', to: '/returns', permission: 'returns.create', icon: Undo2 },
  { label: 'Export Reports', to: '/reports', permission: 'reports.export', icon: Download },
] as const;

function QuickAction({ action }: { action: (typeof ACTIONS)[number] }) {
  const allowed = usePermission(action.permission);
  if (!allowed) return null;
  const Icon = action.icon;
  return (
    <Button asChild variant="outline" size="sm">
      <Link to={action.to}>
        <Icon className="h-4 w-4" aria-hidden />
        {action.label}
      </Link>
    </Button>
  );
}

function QuickActions() {
  return (
    <section aria-label="Quick actions" className="flex flex-wrap gap-2">
      {ACTIONS.map((a) => (
        <QuickAction key={a.label} action={a} />
      ))}
    </section>
  );
}

/* ---------- KPI cards ---------- */

const KPI_DEFS: { key: keyof DashboardData['kpis']; label: string }[] = [
  { key: 'totalAssets', label: 'Total Assets' },
  { key: 'assigned', label: 'Assigned' },
  { key: 'available', label: 'Available' },
  { key: 'underRepair', label: 'Under Repair' },
  { key: 'damaged', label: 'Damaged' },
  { key: 'retired', label: 'Retired' },
  { key: 'totalEmployees', label: 'Total Employees' },
  { key: 'purchasedThisMonth', label: 'Purchased This Month' },
];

function KpiCards({ kpis }: { kpis: DashboardData['kpis'] }) {
  return (
    <section aria-label="Key figures" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {KPI_DEFS.map((k) => (
        <div key={k.key} data-testid={`kpi-${k.key}`} className="rounded-lg border bg-background p-4">
          <p className="text-sm text-muted-foreground">{k.label}</p>
          <p className="mt-1 text-2xl font-semibold">{kpis[k.key].toLocaleString('en-IN')}</p>
        </div>
      ))}
    </section>
  );
}

/* ---------- charts ---------- */

function ChartCard({
  title,
  empty,
  summary,
  children,
}: {
  title: string;
  empty: boolean;
  summary: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-lg border bg-background p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {empty ? (
        <EmptyState message="No data to display yet." />
      ) : (
        <div role="img" aria-label={`${title}: ${summary}`} className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            {children as React.ReactElement}
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

const monthLabel = (m: string) => {
  const [y, mo] = m.split('-');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[Number(mo) - 1] ?? mo} ${y?.slice(2)}`;
};

const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

function Charts({ charts }: { charts: DashboardData['charts'] }) {
  const byCategory = charts.assetsByCategory.map((c) => ({ name: c.category, total: c.total }));
  const av = charts.assignedVsAvailable;
  const statusData = [
    { name: 'Assigned', value: av.assigned },
    { name: 'Available', value: av.available },
    { name: 'Reserved', value: av.reserved },
    { name: 'Under Repair', value: av.underRepair },
    { name: 'Lost', value: av.lost },
    { name: 'Retired', value: av.retired },
  ].filter((d) => d.value > 0);
  const byDept = charts.assetsByDepartment.map((d) => ({ name: d.department, count: d.count }));
  const purchases = charts.monthlyPurchases.map((m) => ({ name: monthLabel(m.month), count: m.count }));
  const trends = charts.assignmentTrends.map((m) => ({
    name: monthLabel(m.month),
    Assigned: m.assigned,
    Returned: m.returned,
  }));
  const conditions = charts.conditionBreakdown.map((c) => ({ name: label(c.condition), value: c.count }));

  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <ChartCard
        title="Assets by Category"
        empty={sum(byCategory.map((d) => d.total)) === 0}
        summary={byCategory.map((d) => `${d.name} ${d.total}`).join(', ')}
      >
        <BarChart data={byCategory}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="name" />
          <YAxis allowDecimals={false} />
          <Tooltip />
          <Bar dataKey="total" name="Assets" fill={COLORS[0]} />
        </BarChart>
      </ChartCard>

      <ChartCard
        title="Assigned vs Available"
        empty={statusData.length === 0}
        summary={statusData.map((d) => `${d.name} ${d.value}`).join(', ')}
      >
        <PieChart>
          <Pie data={statusData} dataKey="value" nameKey="name" outerRadius="75%">
            {statusData.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Pie>
          <Tooltip />
          <Legend />
        </PieChart>
      </ChartCard>

      <ChartCard
        title="Assets by Department"
        empty={sum(byDept.map((d) => d.count)) === 0}
        summary={byDept.map((d) => `${d.name} ${d.count}`).join(', ')}
      >
        <BarChart data={byDept} layout="vertical">
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis type="number" allowDecimals={false} />
          <YAxis type="category" dataKey="name" width={100} />
          <Tooltip />
          <Bar dataKey="count" name="Assigned assets" fill={COLORS[1]} />
        </BarChart>
      </ChartCard>

      <ChartCard
        title="Monthly Purchases"
        empty={sum(purchases.map((d) => d.count)) === 0}
        summary={purchases.map((d) => `${d.name} ${d.count}`).join(', ')}
      >
        <BarChart data={purchases}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="name" />
          <YAxis allowDecimals={false} />
          <Tooltip />
          <Bar dataKey="count" name="Items purchased" fill={COLORS[2]} />
        </BarChart>
      </ChartCard>

      <ChartCard
        title="Assignment Trends"
        empty={sum(trends.map((d) => d.Assigned + d.Returned)) === 0}
        summary={trends.map((d) => `${d.name} assigned ${d.Assigned} returned ${d.Returned}`).join(', ')}
      >
        <LineChart data={trends}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="name" />
          <YAxis allowDecimals={false} />
          <Tooltip />
          <Legend />
          <Line type="monotone" dataKey="Assigned" stroke={COLORS[0]} />
          <Line type="monotone" dataKey="Returned" stroke={COLORS[3]} />
        </LineChart>
      </ChartCard>

      <ChartCard
        title="Asset Condition"
        empty={sum(conditions.map((d) => d.value)) === 0}
        summary={conditions.map((d) => `${d.name} ${d.value}`).join(', ')}
      >
        <PieChart>
          <Pie data={conditions} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%">
            {conditions.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Pie>
          <Tooltip />
          <Legend />
        </PieChart>
      </ChartCard>
    </div>
  );
}

/* ---------- recent activity ---------- */

function RecentCard({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: ReactNode[];
}) {
  return (
    <section aria-label={title} className="rounded-lg border bg-background p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children.length === 0 ? (
        <EmptyState message={empty} />
      ) : (
        <ul className="divide-y text-sm">{children}</ul>
      )}
    </section>
  );
}

const rowCls = 'flex items-center justify-between gap-2 py-2';

function Recent({ recent }: { recent: DashboardData['recent'] }) {
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <RecentCard title="Recently Added Assets" empty="No assets added yet.">
        {recent.assets.map((a) => (
          <li key={a.id} className={rowCls}>
            <Link to={`/assets/${a.id}`} className="min-w-0 truncate hover:underline">
              <span className="font-medium">{a.assetTag}</span> {a.name}
            </Link>
            <span className="flex shrink-0 items-center gap-2">
              <StatusBadge kind="assetStatus" value={a.status} />
              <span className="text-xs text-muted-foreground">{formatDate(a.createdAt)}</span>
            </span>
          </li>
        ))}
      </RecentCard>

      <RecentCard title="Recent Assignments" empty="No assignments yet.">
        {recent.assignments.map((a) => (
          <li key={a.id} className={rowCls}>
            <span className="min-w-0 truncate">
              <Link to={`/assets/${a.assetId}`} className="font-medium hover:underline">
                {a.assetTag}
              </Link>{' '}
              to{' '}
              <Link to={`/employees/${a.employeeId}`} className="hover:underline">
                {a.employeeName}
              </Link>
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">{formatDate(a.assignedAt)}</span>
          </li>
        ))}
      </RecentCard>

      <RecentCard title="Recent Returns" empty="No returns yet.">
        {recent.returns.map((r) => (
          <li key={r.id} className={rowCls}>
            <span className="min-w-0 truncate">
              <Link to={`/assets/${r.assetId}`} className="font-medium hover:underline">
                {r.assetTag}
              </Link>{' '}
              from{' '}
              <Link to={`/employees/${r.employeeId}`} className="hover:underline">
                {r.employeeName}
              </Link>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <StatusBadge kind="condition" value={r.conditionAtReturn} />
              <span className="text-xs text-muted-foreground">{formatDate(r.returnedAt)}</span>
            </span>
          </li>
        ))}
      </RecentCard>

      <RecentCard title="Recent Employees" empty="No employees yet.">
        {recent.employees.map((e) => (
          <li key={e.id} className={rowCls}>
            <Link to={`/employees/${e.id}`} className="min-w-0 truncate hover:underline">
              <span className="font-medium">{e.fullName}</span>{' '}
              <span className="text-muted-foreground">
                {e.employeeCode} · {e.department}
              </span>
            </Link>
            <StatusBadge kind="employeeStatus" value={e.status} />
          </li>
        ))}
      </RecentCard>
    </div>
  );
}

/* ---------- notifications ---------- */

function NotificationsPanel({ data }: { data: DashboardData['notifications'] }) {
  const canAct = usePermission('notifications.view');
  const read = useMarkRead();
  const dismiss = useDismiss();
  const fail = () => toast.error('The notification could not be updated. Please try again.');
  return (
    <section aria-label="Notifications" className="rounded-lg border bg-background p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <Bell className="h-4 w-4" aria-hidden /> Notifications
        <span data-testid="unread-count" className="rounded-full bg-muted px-2 text-xs">
          {data.unreadCount} unread
        </span>
      </h2>
      {data.items.length === 0 ? (
        <EmptyState message="No unread notifications." />
      ) : (
        <ul className="divide-y text-sm">
          {data.items.map((n) => (
            <li key={n.id} className="py-2">
              <p className="font-medium">{n.title}</p>
              <p className="text-muted-foreground">{n.message}</p>
              <p className="text-xs text-muted-foreground">{formatDate(n.createdAt)}</p>
              {canAct && (
                <div className="mt-1 flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => read.mutate(n.id, { onError: fail })}>
                    Mark read
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => dismiss.mutate(n.id, { onError: fail })}>
                    Dismiss
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------- states ---------- */

function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading dashboard" data-testid="dashboard-skeleton" className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-72 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { data, isLoading, isError, isFetching, refetch } = useDashboard();

  let body: ReactNode;
  if (isLoading || (isError && isFetching)) {
    body = <DashboardSkeleton />;
  } else if (isError || !data) {
    // Never render `data` here: it may be a stale response from before the failure.
    body = (
      <div role="alert" className="rounded-lg border border-destructive/50 p-6 text-center">
        <p className="font-medium">The dashboard could not be loaded.</p>
        <p className="mt-1 text-sm text-muted-foreground">Please try again.</p>
        <Button className="mt-3" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        <KpiCards kpis={data.kpis} />
        <Charts charts={data.charts} />
        <Recent recent={data.recent} />
        <NotificationsPanel data={data.notifications} />
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <h1 className="text-xl font-semibold">Dashboard</h1>
      <QuickActions />
      {body}
    </div>
  );
}
