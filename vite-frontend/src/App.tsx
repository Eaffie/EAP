import { Route, Routes, useNavigate, Navigate, useParams } from "react-router-dom";
import { useEffect, useState } from "react";

import IndexPage from "@/pages/index";
import ChangePasswordPage from "@/pages/change-password";
import DashboardPage from "@/pages/dashboard";
import ForwardPage from "@/pages/forward";
import TunnelPage from "@/pages/tunnel";
import NodePage from "@/pages/node";
import UserPage from "@/pages/user";
import ProfilePage from "@/pages/profile";
import LimitPage from "@/pages/limit";
import InboundPage from "@/pages/inbound";
import RelayPage from "@/pages/relay";
import GuidePage from "@/pages/guide";
import MySubPage from "@/pages/my-sub";
import ConfigPage from "@/pages/config";
import DnsPage from "@/pages/dns";
import MonitorPage from "@/pages/monitor";
import StatusPage from "@/pages/status";
import { SettingsPage } from "@/pages/settings";

import AdminLayout from "@/layouts/admin";
import H5Layout from "@/layouts/h5";
import H5SimpleLayout from "@/layouts/h5-simple";

import { isLoggedIn, isAdmin, getCurrentUserRoleId } from "@/utils/auth";
import { siteConfig } from "@/config/site";
import Network from "@/api/network";

// 检测是否为H5模式
const useH5Mode = () => {
  // 立即检测H5模式，避免初始渲染时的闪屏
  const getInitialH5Mode = () => {
    // 检测移动设备或小屏幕。
    // 用 matchMedia 而不是 window.innerWidth:手机双指放大时 innerWidth 会变,
    // 会把「手机版」误判成「桌面版」,布局跟着翻,放大后整页就拖不动了。
    const isMobile = window.matchMedia("(max-width: 768px)").matches;
    // 检测是否为移动端浏览器
    const isMobileBrowser = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    // 检测URL参数是否包含h5模式
    const urlParams = new URLSearchParams(window.location.search);
    const isH5Param = urlParams.get('h5') === 'true';
    
    return isMobile || isMobileBrowser || isH5Param;
  };

  const [isH5, setIsH5] = useState(getInitialH5Mode);

  useEffect(() => {
    const checkH5Mode = () => {
      // 同上:读布局视口,不受双指缩放影响
      const isMobile = window.matchMedia("(max-width: 768px)").matches;
      // 检测是否为移动端浏览器
      const isMobileBrowser = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      // 检测URL参数是否包含h5模式
      const urlParams = new URLSearchParams(window.location.search);
      const isH5Param = urlParams.get('h5') === 'true';
      
      setIsH5(isMobile || isMobileBrowser || isH5Param);
    };

    window.addEventListener('resize', checkH5Mode);
    
    return () => window.removeEventListener('resize', checkH5Mode);
  }, []);

  return isH5;
};

// 简化的路由保护组件 - 使用 React Router 导航避免循环
const ProtectedRoute = ({ children, useSimpleLayout = false, skipLayout = false }: { children: React.ReactNode, useSimpleLayout?: boolean, skipLayout?: boolean }) => {
  const authenticated = isLoggedIn();
  const isH5 = useH5Mode();
  const navigate = useNavigate();
  
  useEffect(() => {
    if (!authenticated) {
      // 使用 React Router 导航，避免无限跳转
      navigate('/', { replace: true });
    }
  }, [authenticated, navigate]);

  if (!authenticated) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-white dark:bg-black">
        <div className="text-lg text-gray-700 dark:text-gray-200"></div>
      </div>
    );
  }

  // 如果跳过布局，直接返回子组件
  if (skipLayout) {
    return <>{children}</>;
  }

  // 根据模式和页面类型选择布局
  let Layout;
  if (isH5 && useSimpleLayout) {
    Layout = H5SimpleLayout;
  } else if (isH5) {
    Layout = H5Layout;
  } else {
    Layout = AdminLayout;
  }
  
  return <Layout>{children}</Layout>;
};


/**
 * 仅管理员可见的页面(监控中心 / DNS / 仪表板)。
 *
 * 以前这里是 `isAdmin() ? <Page/> : <Navigate to="/my-sub"/>` —— 不是管理员就默默跳去
 * 「我的订阅」,用户只会看到「点了没反应、莫名其妙跑到别的页面」,完全不知道是被权限挡了。
 * 现在直接说明白:当前账号是什么角色、这个页面谁能进。
 */
const AdminOnlyPage = ({ title, children }: { title: string; children: React.ReactNode }) => {
  const roleId = getCurrentUserRoleId();
  if (isAdmin()) return <>{children}</>;
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 px-6 text-center">
      <div className="text-3xl">🔒</div>
      <div className="text-lg font-semibold">{title}仅管理员可用</div>
      <div className="text-sm text-default-500 leading-relaxed">
        当前账号是 <b>{roleId === 1 ? "普通用户" : `角色 ${roleId ?? "未知"}`}</b>,
        没有访问这个页面的权限。
        <br />
        需要的话请用管理员账号登录。
      </div>
      <a className="text-sm text-primary underline" href="/my-sub">去「我的订阅」</a>
    </div>
  );
};

// 登录页面路由组件 - 已登录则重定向到dashboard
const LoginRoute = () => {
  const authenticated = isLoggedIn();
  const navigate = useNavigate();
  
  useEffect(() => {
    if (authenticated) {
      // 使用 React Router 导航，避免无限跳转
      // 管理员进仪表板;车友进「我的订阅」(他只关心自己的订阅链接)
      navigate(isAdmin() ? '/dashboard' : '/my-sub', { replace: true });
    }
  }, [authenticated, navigate]);
  
  if (authenticated) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-100 dark:bg-black">
        <div className="text-lg text-gray-700 dark:text-gray-200"></div>
      </div>
    );
  }
  
  return <IndexPage />;
};

/**
 * 公开状态页的访问路径(后台「监控 → 状态页 → 访问路径」可改,存在 monitor_setting.status_path)。
 * 路由每次渲染都要拿它比对,所以在模块级缓存一次:同一页面生命周期内多个路由切换只请求一次。
 */
const DEFAULT_STATUS_PATH = "status";
let cachedStatusPath: string | null = null;
let statusPathPending: Promise<string> | null = null;

/** 和后台同口径:去首尾空格、转小写;空值按默认 status 处理 */
const normalizeStatusPath = (raw: unknown): string => {
  if (typeof raw !== "string") return DEFAULT_STATUS_PATH;
  const p = raw.trim().toLowerCase();
  return p || DEFAULT_STATUS_PATH;
};

const loadStatusPath = (): Promise<string> => {
  if (cachedStatusPath) return Promise.resolve(cachedStatusPath);
  if (!statusPathPending) {
    statusPathPending = Network.get("/open_api/status_path")
      .then((r: any) => {
        const p = r && r.code === 0 && r.data ? normalizeStatusPath(r.data.path) : DEFAULT_STATUS_PATH;
        cachedStatusPath = p;
        return p;
      })
      .catch(() => DEFAULT_STATUS_PATH)
      .finally(() => { statusPathPending = null; });
  }
  return statusPathPending;
};

/**
 * 状态页路由:参数和后台配置一致才渲染 StatusPage,不一致就悄悄回登录页 ——
 * 不提示 404,免得别人拿路径瞎试还能看出哪个存在。
 * 只认当前配置的那一个路径;/status 别名已移除 —— 配置成别的后缀后,/status 不再可用(回登录页)。
 */
const StatusRoute = () => {
  const { statusPath } = useParams<{ statusPath: string }>();
  // 有缓存就直接用,避免先闪一下登录页再跳回来
  const [configured, setConfigured] = useState<string | null>(cachedStatusPath);

  useEffect(() => {
    let alive = true;
    loadStatusPath().then((p) => { if (alive) setConfigured(p); });
    return () => { alive = false; };
  }, []);

  if (configured === null) {
    // 配置还没拿到:先占位,不做任何跳转
    return <div className="min-h-screen bg-white dark:bg-black" />;
  }

  return statusPath === configured ? <StatusPage /> : <Navigate to="/" replace />;
};

function App() {
  // 立即设置页面标题（使用已从缓存读取的配置）
  useEffect(() => {
    document.title = siteConfig.name;
    
    // 异步检查是否有配置更新
    const checkTitleUpdate = async () => {
      try {
        // 引入必要的函数
        const { getCachedConfig } = await import('@/config/site');
        const cachedAppName = await getCachedConfig('app_name');
        if (cachedAppName && cachedAppName !== document.title) {
          document.title = cachedAppName;
        }
      } catch (error) {
        console.warn('检查标题更新失败:', error);
      }
    };

    // 延迟检查，避免阻塞初始渲染
    const timer = setTimeout(checkTitleUpdate, 100);

    return () => clearTimeout(timer);
  }, []);

  return (
    <Routes>
      <Route path="/" element={<LoginRoute />} />
      <Route 
        path="/change-password" 
        element={
          <ProtectedRoute skipLayout={true}>
            <ChangePasswordPage />
          </ProtectedRoute>
        } 
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            {/* 仪表板是账号级口径,车友一切按线路算 → 直接送他去「我的订阅」 */}
            <AdminOnlyPage title="仪表板"><DashboardPage /></AdminOnlyPage>
          </ProtectedRoute>
        }
      />
      <Route
        path="/forward"
        element={
          <ProtectedRoute>
            <ForwardPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/inbound"
        element={
          <ProtectedRoute>
            <InboundPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/relay-landing"
        element={
          <ProtectedRoute>
            <RelayPage />
          </ProtectedRoute>
        }
      />
      {/* 老路由保留:书签、旧链接、别人发的地址不会 404 */}
      <Route path="/relay" element={<Navigate to="/relay-landing" replace />} />
      <Route path="/landing" element={<Navigate to="/relay-landing" replace />} />
      <Route
        path="/guide"
        element={
          <ProtectedRoute>
            <GuidePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/my-sub"
        element={
          <ProtectedRoute>
            <MySubPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/tunnel"
        element={
          <ProtectedRoute>
            <TunnelPage />
          </ProtectedRoute>
        } 
      />
      <Route 
        path="/node" 
        element={
          <ProtectedRoute>
            <NodePage />
          </ProtectedRoute>
        } 
      />
      <Route 
        path="/user" 
        element={
          <ProtectedRoute useSimpleLayout={true}>
            <UserPage />
          </ProtectedRoute>
        } 
      />
      <Route 
        path="/profile" 
        element={
          <ProtectedRoute>
            <ProfilePage />
          </ProtectedRoute>
        } 
      />
      <Route 
        path="/limit" 
        element={
          <ProtectedRoute useSimpleLayout={true}>
            <LimitPage />
          </ProtectedRoute>
        } 
      />
      <Route 
        path="/config" 
        element={
          <ProtectedRoute useSimpleLayout={true}>
            <ConfigPage />
          </ProtectedRoute>
        } 
      />
      <Route
        path="/dns"
        element={
          <ProtectedRoute>
            <AdminOnlyPage title="DNS 解析"><DnsPage /></AdminOnlyPage>
          </ProtectedRoute>
        }
      />
      <Route 
        path="/settings" 
        element={<SettingsPage />}
      />
      <Route
        path="/monitor"
        element={
          <ProtectedRoute>
            <AdminOnlyPage title="监控中心"><MonitorPage /></AdminOnlyPage>
          </ProtectedRoute>
        }
      />
      {/* 公开状态页:不登录也能看,面板里没打开时只显示「未开启」。
          路径可自定义(status_path);/status 是默认值,也永远兼容(配置成别的路径时自动跳过去) */}
      {/* 自定义状态页路径。动态路由必须放最后,不能挡在静态路由前面 */}
      <Route path="/:statusPath" element={<StatusRoute />} />
      {/* 多层深路径(如 /a/b)也不会白屏:统一回登录页 */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default App;
