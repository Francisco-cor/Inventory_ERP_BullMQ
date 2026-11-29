import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Link, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { LanguageSelect } from "./components/LanguageSelect.js";
import { AuthProvider, useAuth } from "./auth/AuthContext.js";
import { LoginPage } from "./pages/LoginPage.js";
import { useI18n, type TranslationKey } from "./i18n/index.js";

// Route-level code splitting keeps recharts and the detail/products views out
// of the initial dashboard bundle.
const DashboardPage = lazy(async () => ({
  default: (await import("./pages/DashboardPage.js")).DashboardPage,
}));
const OrderDetailPage = lazy(async () => ({
  default: (await import("./pages/OrderDetailPage.js")).OrderDetailPage,
}));
const ProductsPage = lazy(async () => ({
  default: (await import("./pages/ProductsPage.js")).ProductsPage,
}));
const StockPage = lazy(async () => ({
  default: (await import("./pages/StockPage.js")).StockPage,
}));
import { ToastProvider } from "./components/ui/toast.js";
import { cn } from "./lib/utils.js";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const ROLE_KEY: Record<string, TranslationKey> = {
  admin: "role.admin",
  operador: "role.operador",
  lector: "role.lector",
};

function NavLink({ to, children }: { to: string; children: React.ReactNode }) {
  const loc = useLocation();
  const active = loc.pathname === to || (to !== "/" && loc.pathname.startsWith(to));
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-md px-3 py-1 text-xs font-medium transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
      )}
    >
      {children}
    </Link>
  );
}

function Header() {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  return (
    <header className="sticky top-0 z-40 flex items-center justify-between border-b bg-[#0d1117] px-4 py-3">
      <div className="flex items-center gap-6">
        <Link to="/" className="flex flex-col">
          <h1 className="text-sm font-bold tracking-tight text-foreground">{t("app.title")}</h1>
          <p className="text-[11px] text-muted-foreground">{t("app.tagline")}</p>
        </Link>
        <nav aria-label={t("nav.label")} className="hidden items-center gap-1 md:flex">
          <NavLink to="/">{t("nav.dashboard")}</NavLink>
          <NavLink to="/productos">{t("nav.products")}</NavLink>
          <NavLink to="/stock">{t("nav.stock")}</NavLink>
        </nav>
      </div>
      <div className="flex items-center gap-3">
        <LanguageSelect className="hidden sm:flex" />
        {user ? (
          <span className="hidden text-[11px] text-muted-foreground md:inline">
            {user.id} · {ROLE_KEY[user.role] ? t(ROLE_KEY[user.role]) : user.role}
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => void logout()}
          className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {t("header.logout")}
        </button>
      </div>
    </header>
  );
}

function AppRoutes() {
  const { status } = useAuth();
  const { t } = useI18n();

  if (status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" role="status">
        <p className="text-xs text-muted-foreground">{t("app.checkingSession")}</p>
      </div>
    );
  }

  if (status === "anonymous") {
    return <LoginPage />;
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header />
      <main className="flex-1">
        <ErrorBoundary title={t("errors.boundaryTitle")} retryLabel={t("common.retry")}>
          <Suspense
            fallback={
              <div className="p-8 text-center text-xs text-muted-foreground" role="status">
                {t("common.loading")}
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/ordenes/:id" element={<OrderDetailPage />} />
              <Route path="/productos" element={<ProductsPage />} />
              <Route path="/stock" element={<StockPage />} />
              <Route
                path="*"
                element={
                  <div className="p-8 text-center text-sm text-muted-foreground">
                    {t("app.notFound")}
                  </div>
                }
              />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </main>
      <footer className="border-t px-4 py-2 text-center text-[10px] text-muted-foreground">
        {t("app.footer")}
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
