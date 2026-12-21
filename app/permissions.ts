import { t } from "./i18n";

export const permissionChoices = () => [
  { mode: "ask", label: t("需要确认", "Ask first"), detail: t("操作需要授权时，先询问你", "Ask before actions that need approval") },
  { mode: "auto", label: t("自动审批", "Auto"), detail: t("由当前内核判断是否需要询问", "Let the engine decide when to ask") },
  { mode: "full", label: t("完全访问", "Full access"), detail: t("允许执行内核支持的全部操作", "Allow all actions supported by the engine") },
] as const;
