import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { EditableTextComponent } from '../editable-text/editable-text.component';
import {
    SvgIconTextKeyComponent,
    SvgKeyboardKeyComponent,
    SvgKeystrokeKeyComponent,
    SvgMouseClickKeyComponent,
    SvgMouseKeyComponent,
    SvgMouseMoveKeyComponent,
    SvgMouseScrollKeyComponent,
    SvgMouseSpeedKeyComponent,
    SvgOneLineTextKeyComponent,
    SvgSecondaryRoleComponent,
    SvgSingleIconKeyComponent,
    SvgSwitchKeymapKeyComponent,
    SvgTextIconKeyComponent,
    SvgTwoLineTextKeyComponent,
} from './keys';
import { SvgKeyboardComponent } from './keyboard';
import { SvgModuleComponent } from './module';
import { SvgSpriteImage } from './svg-sprite-image';

const components = [
    EditableTextComponent,
    SvgIconTextKeyComponent,
    SvgKeyboardComponent,
    SvgKeyboardKeyComponent,
    SvgKeystrokeKeyComponent,
    SvgModuleComponent,
    SvgMouseClickKeyComponent,
    SvgMouseKeyComponent,
    SvgMouseMoveKeyComponent,
    SvgMouseScrollKeyComponent,
    SvgMouseSpeedKeyComponent,
    SvgOneLineTextKeyComponent,
    SvgSecondaryRoleComponent,
    SvgSingleIconKeyComponent,
    SvgSpriteImage,
    SvgSwitchKeymapKeyComponent,
    SvgTextIconKeyComponent,
    SvgTwoLineTextKeyComponent,
];

/** The keyboard picture. On its own, so the MCP app's Lighting Studio can show it without the rest of Agent. */
@NgModule({
    declarations: components,
    imports: [CommonModule, FormsModule],
    exports: components,
})
export class KeyboardSvgModule {
}
