import { AppState } from 'react-native';
import type { Stopper } from './engine';

/** Whether the person left the app since a moment, and when they are back. */
export class Leaves {
  private left = false;
  private returned: (() => void) | undefined;
  private readonly heard = AppState.addEventListener('change', state => {
    if (state === 'background') this.left = true;
    if (state === 'active') this.returned?.();
  });

  get happened(): boolean {
    return this.left || AppState.currentState === 'background';
  }

  /** Back on screen, or stopped: then there is nothing to wait for. */
  async over(stopper: Stopper): Promise<void> {
    if (AppState.currentState !== 'active' && !stopper.requested) {
      await new Promise<void>(resolve => {
        this.returned = resolve;
        stopper.onStop(resolve);
      });
    }
    this.left = false;
  }

  forget(): void {
    this.heard.remove();
  }
}
