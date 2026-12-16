/**
 * @file node-service.ts
 * @description HTTP client for Ergo node REST endpoints without WebAssembly dependencies.
 * @module lib/utils
 */
import axios, { AxiosInstance } from "axios";
import JSONbig from "json-bigint";
import { NODE_REQUEST_TIMEOUT_MS, NodePool } from "./node-pool";
export const JSONBI = JSONbig({ useNativeBigInt: true });

/** The HTTP status that the node answered with, or undefined if it did not answer. */
function responseStatus(error: unknown): number | undefined {
  return axios.isAxiosError(error) ? error.response?.status : undefined;
}

/** Whether the error is the node's answer to the request (e.g. 404), not a sign that the node is failing. */
function isAnswer(error: unknown): boolean {
  const status = responseStatus(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export class NodeService {
  private readonly pool: NodePool;
  private readonly backends: Map<string, AxiosInstance>;
  private apiKey = "";

  constructor(nodes: string | NodePool) {
    this.pool = typeof nodes === "string" ? new NodePool([nodes]) : nodes;
    this.backends = new Map(
      this.pool.urls.map((url) => [
        url,
        axios.create({
          baseURL: url,
          transformResponse: (data: any) => JSONBI.parse(data),
          timeout: NODE_REQUEST_TIMEOUT_MS,
          headers: { "Content-Type": "application/json" },
        }),
      ])
    );
  }

  /** Runs the request on the first node that answers it. */
  private async withFailover<T>(request: (backend: AxiosInstance) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (const url of this.pool.candidates()) {
      try {
        return await request(this.backends.get(url)!);
      } catch (e) {
        if (isAnswer(e)) throw e;
        this.pool.reportFailure(url);
        lastError = e;
      }
    }
    throw lastError;
  }

  /**
   * GETs a resource that some nodes may not know about yet. Rejects with a 404 only if at least two
   * nodes (or the only one) answer 404 and no node has the resource. Otherwise rejects with another error.
   */
  private async getFromAnyNode(path: string): Promise<any> {
    const [first, ...others] = this.pool.candidates();
    const ask = async (url: string) => {
      try {
        return (await this.backends.get(url)!.get(path)).data;
      } catch (e) {
        if (!isAnswer(e)) this.pool.reportFailure(url);
        throw e;
      }
    };

    const results = await Promise.allSettled([ask(first)]);
    if (results[0].status === "rejected") results.push(...(await Promise.allSettled(others.map(ask))));

    const found = results.find((r) => r.status === "fulfilled");
    if (found) return found.value;

    const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    const notFound = errors.filter((e) => responseStatus(e) === 404);
    if (notFound.length >= Math.min(2, this.pool.urls.length)) throw notFound[0];
    throw errors.find((e) => responseStatus(e) !== 404) ?? new Error(`Not enough nodes answered GET ${path}`);
  }

  async get(url: string, headers?: any, params?: any) {
    return this.withFailover((backend) => backend.get(url, { headers: { "Content-Type": "application/json", ...headers }, params })).then((res: any) => res.data);
  }

  async head(url: string) {
    return this.withFailover((backend) => backend.head(url, { timeout: 1000 }))
      .then((res: any) => res.status)
      .catch((e: any) => e.response?.status || 500);
  }

  async post(url: string, headers?: any, params?: any) {
    return this.withFailover((backend) => backend.post(url, params, { headers: { "Content-Type": "application/json", ...headers } }));
  }

  async getAuthorized(url: string, params: any) {
    return this.get(url, { api_key: this.apiKey }, params);
  }

  async checkUnconfirmedTx(id: string) {
    return this.head(`/transactions/unconfirmed/${id}`);
  }

  async postAuthorized(url: string, params: any) {
    return this.post(url, { api_key: this.apiKey }, params);
  }

  async getUnspentBoxByTokenId(tokenId: string) {
    return this.get(`/blockchain/box/unspent/byTokenId/${tokenId}`);
  }

  async getTokenInfo(tokenId: string) {
    return this.get(`/blockchain/token/byId/${tokenId}`);
  }

  async getWalletTxsByScanId(scanId: number, minInclusionHeight?: number, maxInclusionHeight?: number, minConfirmations?: number, maxConfirmations?: number): Promise<any> {
    return this.getAuthorized(`/wallet/transactionsByScanId/${scanId}`, {
      minInclusionHeight,
      maxInclusionHeight,
      minConfirmations,
      maxConfirmations,
    });
  }

  async getSpentBoxesByScanId(scanId: number, minInclusionHeight?: number, maxInclusionHeight?: number, minConfirmations?: number, maxConfirmations?: number): Promise<any> {
    return this.getAuthorized(`/scan/spentBoxes/${scanId}`, {
      minInclusionHeight,
      maxInclusionHeight,
      minConfirmations,
      maxConfirmations,
    });
  }

  async getUnSpentBoxesByScanId(scanId: number, minInclusionHeight?: number, maxInclusionHeight?: number, minConfirmations?: number, maxConfirmations?: number): Promise<any> {
    return this.getAuthorized(`/scan/unspentBoxes/${scanId}`, {
      minInclusionHeight,
      maxInclusionHeight,
      minConfirmations,
      maxConfirmations,
    });
  }

  async getUnSpentBoxesByAddress(address: string, offset: number, limit: number, sortDirection = "desc"): Promise<any> {
    return this.post(`/blockchain/box/unspent/byAddress?offset=${offset}&limit=${limit}&sortDirection=${sortDirection}`, { "Content-Type": "text/plain" }, `${address}`).then(
      (res) => res.data
    );
  }

  async getUnconfirmedTxByErgoTree(ergoTree: string, offset: number, limit: number): Promise<any> {
    return this.post(`/transactions/unconfirmed/byErgoTree?offset=${offset}&limit=${limit}`, {}, `${ergoTree}`).then((res) => res.data);
  }

  async getInfo(): Promise<any> {
    return this.get("/info");
  }

  async getLastHeadersTimestamp(): Promise<any> {
    const lastHeader = (await this.get("/blocks/lastHeaders/1"))[0];
    return lastHeader.timestamp;
  }

  async getStatus(): Promise<any> {
    return this.getAuthorized("/wallet/status", {});
  }

  async getWalletHeight(): Promise<number> {
    const status = await this.getStatus();
    return status.walletHeight;
  }

  async getNetworkHeight(): Promise<number> {
    const info = await this.get(`/info`);
    return info.fullHeight;
  }

  async getNetworkIndexedHeight(): Promise<number> {
    const info = await this.get(`/blockchain/indexedHeight`);
    return info.indexedHeight;
  }

  async getUTXOBoxByIdWithPool(boxId: string): Promise<any> {
    const data = await this.get(`/utxo/withPool/byId/${boxId}`);
    for (const i of Object.keys(data.additionalRegisters)) {
      data.additionalRegisters[i] = {
        serializedValue: data.additionalRegisters[i],
      };
    }
    return data;
  }

  async getUTXOBoxById(boxId: string): Promise<any> {
    const data = await this.get(`/utxo/byId/${boxId}`);
    for (const i of Object.keys(data.additionalRegisters)) {
      data.additionalRegisters[i] = {
        serializedValue: data.additionalRegisters[i],
      };
    }
    return data;
  }

  async getBalance(address: string): Promise<any> {
    return this.post(`/blockchain/balance`, { "Content-Type": "text/plain" }, `${address}`).then((res) => res.data);
  }

  async getHeaderIdByHeight(height: number): Promise<string> {
    return (await this.get(`/blocks/at/${height}`))[0];
  }

  async getInfoByHeight(height: number): Promise<any> {
    const HeaderId = await this.getHeaderIdByHeight(height);
    return this.get(`/blocks/${HeaderId}/header`);
  }

  async checkTransaction(tx: any): Promise<any> {
    return this.post(`transactions/check`, [], tx);
  }

  async chainSliceInfo(height: number): Promise<any> {
    return this.get(`blocks/chainSlice?fromHeight=${height - 10}&toHeight=${height}`);
  }

  async getBoxById(Id: string) {
    const data = await this.get(`/blockchain/box/byId/${Id}`);
    return data;
  }

  async getTokenById(Id: string) {
    return await this.get(`/blockchain/token/byId/${Id}`);
  }

  async getTxsById(Id: string) {
    return this.getFromAnyNode(`/blockchain/transaction/byId/${Id}`);
  }

  async postTransaction(tx: any): Promise<any> {
    return this.post(`transactions`, [], tx).then((res) => res.data);
  }

  async p2s(body: any): Promise<any> {
    return this.postAuthorized(`script/p2sAddress`, body).then((res) => res.data.address);
  }

  async getTransactionById(id: string): Promise<any> {
    return this.getAuthorized(`/wallet/transactionById`, {
      id,
    });
  }

  async getUnconfirmedTransactionById(id: string): Promise<any> {
    return this.getFromAnyNode(`/transactions/unconfirmed/byTransactionId/${id}`);
  }

  async getBlockInfo(blockHeight: number): Promise<any> {
    const blockId = (await this.get(`/blocks/at/${blockHeight}`))[0];
    return await this.get(`/blocks/${blockId}`);
  }
}
