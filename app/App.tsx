import { mount } from "nsh";
import { Jelli } from "jelli/native";
import { App } from "./JelliApp";

mount(() => App({ client: Jelli }));
