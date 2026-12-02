import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import App from "./App";
import "./styles.css";

dayjs.locale("zh-cn");
const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: "#2a78d6",
          colorSuccess: "#0ca30c",
          colorWarning: "#d08c00",
          colorError: "#d03b3b",
          borderRadius: 6,
          fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
          colorBgLayout: "#f5f6f8",
        },
        components: {
          Layout: { siderBg: "#ffffff", headerBg: "#ffffff", headerHeight: 56, headerPadding: "0 24px" },
          Menu: {
            itemBg: "transparent", itemColor: "#4e5560", itemHoverBg: "#f3f4f6", itemHoverColor: "#1f2329",
            itemSelectedBg: "#eef4fc", itemSelectedColor: "#1f2329", itemHeight: 38, itemMarginInline: 8, itemBorderRadius: 6,
            activeBarBorderWidth: 0, iconSize: 15,
          },
          Table: { headerBg: "#f7f8fa" },
        },
      }}
    >
      <AntApp>
        <QueryClientProvider client={qc}>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>,
);
