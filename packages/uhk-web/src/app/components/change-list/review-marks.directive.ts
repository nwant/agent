import { Directive, ElementRef, inject, Input, NgZone, OnChanges, OnDestroy, OnInit } from '@angular/core';

import type { PictureLighting, RowPicture } from '../../review/change-list';
import { getColorsOf } from '../../util/get-colors-of';

const SVG = 'http://www.w3.org/2000/svg';
const MARK_CLASSES = ['review-added', 'review-changed', 'review-removed', 'review-uses'];
const PLUS_CLASS = 'review-plus';
const LIT_CLASSES = ['review-lit', 'review-dim'];

/**
 * Marks changed keys on Agent's keyboard component: put it on an element that holds an <svg-keyboard>. Like Lighting
 * Studio's preview, it works on the keys' elements from outside, so the keyboard component doesn't need to know about
 * Review changes. The look is in change-list.component.scss.
 */
@Directive({ selector: '[reviewMarks]' })
export class ReviewMarksDirective implements OnInit, OnChanges, OnDestroy {
    @Input('reviewMarks') marks: RowPicture['marks'] = [];
    /** LED settings pictures: every key lit in its colour, and the keys not marked dimmed when asked. */
    @Input() reviewLighting?: PictureLighting;

    private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly zone = inject(NgZone);
    private observer?: MutationObserver;
    private frame = 0;

    ngOnInit(): void {
        // The keyboard draws its keys after it gets a layer, and again when the layer changes: mark them once they're there.
        this.zone.runOutsideAngular(() => {
            this.observer = new MutationObserver(() => this.schedule());
            this.observer.observe(this.element.nativeElement, { childList: true, subtree: true });
        });
    }

    ngOnChanges(): void {
        this.schedule();
    }

    ngOnDestroy(): void {
        this.observer?.disconnect();
        cancelAnimationFrame(this.frame);
    }

    private schedule(): void {
        cancelAnimationFrame(this.frame);
        this.zone.runOutsideAngular(() => this.frame = requestAnimationFrame(() => this.paint()));
    }

    private paint(): void {
        const root = this.element.nativeElement;
        // Our own changes to the keys mustn't wake the observer.
        this.observer?.disconnect();
        root.querySelectorAll(`.${PLUS_CLASS}`).forEach(plus => plus.remove());
        root.querySelectorAll<SVGElement>(MARK_CLASSES.map(name => `.${name}`).join(', '))
            .forEach(key => key.classList.remove(...MARK_CLASSES));
        root.querySelectorAll<SVGElement>(LIT_CLASSES.map(name => `.${name}`).join(', ')).forEach(key => {
            key.classList.remove(...LIT_CLASSES);
            key.style.removeProperty('--review-fill');
            key.style.removeProperty('--review-ink');
        });
        if (this.reviewLighting) {
            this.light(root, this.reviewLighting);
        } else {
            this.mark(root);
        }
        this.observer?.observe(root, { childList: true, subtree: true });
    }

    private key(root: HTMLElement, moduleId: number, keyId: number): SVGGraphicsElement | null {
        return root.querySelector<SVGGraphicsElement>(`[moduleId="${moduleId}"] > [id="key-${keyId}"]`);
    }

    /** Each key in its colour, with a readable label on it; the keys a change doesn't touch dimmed. */
    private light(root: HTMLElement, { fills, dimOthers }: PictureLighting): void {
        const marked = new Set(this.marks?.map(({ moduleId, keyId }) => `${moduleId}/${keyId}`));
        for (const { moduleId, keyId, colour } of fills) {
            const key = this.key(root, moduleId, keyId);
            if (!key) {
                continue;
            }
            const rgb = { r: parseInt(colour.slice(1, 3), 16), g: parseInt(colour.slice(3, 5), 16), b: parseInt(colour.slice(5, 7), 16) };
            key.classList.add('review-lit');
            key.style.setProperty('--review-fill', colour);
            key.style.setProperty('--review-ink', getColorsOf(rgb).fontColorAsHex || '#fff');
            if (dimOthers && !marked.has(`${moduleId}/${keyId}`)) {
                key.classList.add('review-dim');
            }
        }
    }

    private mark(root: HTMLElement): void {
        for (const { moduleId, keyId, mark } of this.marks ?? []) {
            const key = this.key(root, moduleId, keyId);
            if (!key) {
                continue;
            }
            key.classList.add(`review-${mark}`);
            if (mark === 'added') {
                this.addPlus(key);
            }
        }
    }

    /** A small + in the key's top right corner, so "added" isn't told by colour alone. */
    private addPlus(key: SVGGraphicsElement): void {
        const box = key.getBBox();
        if (!box.width) {
            return;
        }
        const plus = document.createElementNS(SVG, 'text');
        plus.classList.add(PLUS_CLASS);
        plus.setAttribute('x', String(box.x + box.width - 5));
        plus.setAttribute('y', String(box.y + 17));
        plus.setAttribute('text-anchor', 'end');
        plus.textContent = '+';
        key.appendChild(plus);
    }
}
