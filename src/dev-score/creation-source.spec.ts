import { etherscanCreations } from './creation-source.js';

const WALLET = '0x1111111111111111111111111111111111111111';
const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('etherscanCreations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps only the successful contracts the wallet deployed itself', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      answer({
        status: '1',
        message: 'OK',
        result: [
          // A deployment
          {
            to: '',
            contractAddress: '0xAAAA000000000000000000000000000000000001',
            isError: '0',
            timeStamp: '1700000000',
          },
          // A failed deployment
          {
            to: '',
            contractAddress: '0xaaaa000000000000000000000000000000000002',
            isError: '1',
            timeStamp: '1700000100',
          },
          // A transfer
          {
            to: '0xbbbb000000000000000000000000000000000003',
            contractAddress: '',
            isError: '0',
            timeStamp: '1700000200',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const creations = await etherscanCreations('key', [
      'ethereum',
      'bsc',
    ]).creationsBy('ethereum', WALLET);
    expect(creations).toEqual([
      {
        address: '0xaaaa000000000000000000000000000000000001',
        createdAt: new Date(1_700_000_000_000),
      },
    ]);
    const url = new URL(fetchMock.mock.calls[0][0] as URL);
    expect(url.searchParams.get('chainid')).toBe('1');
    expect(url.searchParams.get('action')).toBe('txlist');
  });

  it('reads an empty history as no creations, and a refusal as no answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          answer({ status: '0', message: 'No transactions found', result: [] }),
        )
        .mockResolvedValueOnce(
          answer({
            status: '0',
            message: 'NOTOK',
            result:
              'Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage.',
          }),
        ),
    );
    const source = etherscanCreations('key', ['ethereum', 'bsc']);
    expect(await source.creationsBy('ethereum', WALLET)).toEqual([]);
    expect(await source.creationsBy('bsc', WALLET)).toBeNull();
  });

  it('never says the key when the source fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('', { status: 500 })),
    );
    await expect(
      etherscanCreations('secret-key').creationsBy('ethereum', WALLET),
    ).rejects.toThrow(/^Etherscan answered 500$/);
  });
});
