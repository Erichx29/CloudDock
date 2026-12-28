import { http } from '@kit.NetworkKit';

/** 端口/DAV 探活：保持“以 1900 WebDAV 为唯一运行判据” */
export class HttpProbe {
  static async probe(port: number = 1900): Promise<boolean> {
    const req = http.createHttp();
    try {
      const res = await req.request('http://127.0.0.1:' + String(port) + '/', {
        method: http.RequestMethod.OPTIONS,
        connectTimeout: 1200,
        readTimeout: 1200
      });
      if (res.responseCode < 200 || res.responseCode >= 500) {
        return false;
      }
      const headers = res.header as Record<string, string>;
      const keys = Object.keys(headers);
      if (keys.length === 0) {
        return true;
      }
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i].toLowerCase();
        if (k === 'dav' || k === 'ms-author-via') {
          return true;
        }
      }
      return false;
    } catch (err) {
      return false;
    } finally {
      req.destroy();
    }
  }

  static async adminAlive(): Promise<boolean> {
    return await HttpProbe.httpProbe('http://127.0.0.1:3000/login', http.RequestMethod.GET);
  }

  private static async httpProbe(url: string, method: http.RequestMethod): Promise<boolean> {
    const req = http.createHttp();
    try {
      const res = await req.request(url, {
        method: method,
        connectTimeout: 1200,
        readTimeout: 1200
      });
      return res.responseCode >= 200 && res.responseCode < 500;
    } catch (err) {
      return false;
    } finally {
      req.destroy();
    }
  }
}
