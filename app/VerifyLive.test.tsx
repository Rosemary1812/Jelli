import { verifyNavigation } from "./verify-navigation";

verifyNavigation("live workspace", (app, path) => app.screenshot(path));
