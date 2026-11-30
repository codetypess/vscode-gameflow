export interface PrototypeCamera { x: number; y: number; zoom: number }

export interface PrototypeLocation {
  documentId: string;
  pageId: string;
  nodeId?: string;
  camera?: PrototypeCamera;
}

export interface PrototypeReveal {
  type: "revealPrototype";
  location: PrototypeLocation;
  canReturn: boolean;
}

interface Visit {
  file: string;
  location: PrototypeLocation;
}

/** Each open editor keeps the route by which its current prototype was reached. */
export class PrototypeNavigation {
  private routes = new Map<string, { pageId: string; previous: Visit[] }>();
  constructor(private reveal: (file: string, message: PrototypeReveal) => Promise<void>) {}

  async open(source: Visit, target: Visit, continuing: boolean) {
    const route = this.routes.get(source.file);
    const previous = continuing && route?.pageId === source.location.pageId ? route.previous : [];
    await this.visit(target, [...previous, source]);
  }

  async back(file: string, pageId: string) {
    const route = this.routes.get(file);
    const target = route?.previous.at(-1);
    if (route?.pageId === pageId && target) await this.visit(target, route.previous.slice(0, -1));
  }

  forget(file: string) { this.routes.delete(file); }

  private async visit(target: Visit, previous: Visit[]) {
    await this.reveal(target.file, { type: "revealPrototype", location: target.location, canReturn: previous.length > 0 });
    this.routes.set(target.file, { pageId: target.location.pageId, previous });
  }
}
