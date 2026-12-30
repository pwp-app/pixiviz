// Pure Web-standard scraper and public attack scanner signatures shared across
// Workers (including non-nodejs_compat mirrors) and standalone Node adapters.

const automatedAgent =
  /\b(?:java(?:\/|[\s_;)]|$)|apache-httpclient|commons-httpclient|okhttp|jetty\/|reactornetty|unirest|ahc\/|jersey\/|jsoup|htmlunit|hutool|go-http-client|gohttp|fasthttp|go-resty|(?:go)?colly|gorequest|imroc\/req|python(?:-requests|-urllib\d*|-httpx)?|urllib\d*|aiohttp|httpx|pycurl|scrapy|mechanize|twisted|tornado\/|requests\/|(?:lib)?curl|wget|aria2|axel\/|httpie|libwww-perl|lwp-(?:trivial|request|simple)|guzzlehttp|symfony-http-client|reqwest|ureq|isahc|axios\/|node-fetch|undici|got\s*\(|superagent|faraday|typhoeus|rest-client\/|restsharp|(?:windows)?powershell|dart:io|dio\/)/i;

const attackScannerAgent =
  /\b(?:sqlmap|nikto|nuclei|acunetix|nessus|openvas|qualys|nexpose|appscan|awvs|netsparker|invicti|w3af|arachni|skipfish|wapiti|owasp[\s_-]*zap|zaproxy|burp(?:suite|collaborator)?|xray|goby|afrog|fscan|ezscan|pocassist|xpoc|kunyu|gobuster|dirbuster|dirb|ffuf|feroxbuster|wfuzz|dirsearch|katana|hakrawler|dalfox|xsstrike|commix|jaeles|wpscan|joomscan|droopescan|cmseek|whatweb|httprobe|subfinder|amass|naabu|masscan|zgrab\d*|zmap|nmap|censys(?:inspect)?|shodan|expanse|palo\s*alto|l9explore|l9tcpid|leakix|criminalip|fofa|zoomeye|binaryedge|stretchoid|onyphe|projectdiscovery|internetmeasurement)\b/i;

export const scannerHeaderNames = [
  'acunetix-product',
  'acunetix-scanning-agreement',
  'x-acunetix-version',
  'x-scanner',
  'x-netsparker-hmac',
  'x-nessus',
  'x-openvas',
  'x-xray',
  'x-awvs',
] as const;

const exploitPayload =
  /(?:\$\{|%24%7b)(?:jndi|lower|upper|env|sys|date|main|java|ctx):|\(\)\s*\{\s*:;\s*\}|(?:%00|\x00)/i;

const rawTraversal = /(?:^|\/)(?:\.\.|%2e%2e|%252e%252e)(?:\/|\\|%2f|%5c|$)|\\|%5c/i;

const queryExploitPayload =
  /(?:\bunion\s+(?:all\s+)?select\b|<script[\s>]|%3cscript|\bphp:\/\/(?:input|filter)|\/etc\/(?:passwd|shadow)\b|\/proc\/self\/|\bwin\.ini\b|\bwaitfor\s+delay\b)/i;

const scannerExtension =
  /\.(?:php\d*|phtml|phar|asp|aspx|ashx|asmx|jsp|jspx|do|action|cgi|pl|py|rb|sh|bat|cmd|dll|exe|msi|sql|sqlite\d*|bak|old|orig|swp|swo|save|dist|ini|conf|cfg|yaml|yml|toml|log|pem|key|crt|p12|pfx|rar|tar|tgz|gz|7z|war|ear|jar)$/i;

const scannerPrefix =
  /^\/(?:wp-(?:admin|login|content|includes|json|config)|wordpress|xmlrpc|phpmyadmin|pma|myadmin|mysql|adminer|dbadmin|cgi-bin|actuator|jolokia|jmx-console|web-console|invoker|vendor\/phpunit|phpunit|laravel|symfony|yii|thinkphp|druid|nacos|apisix|geoserver|solr|jenkins|hudson|boaform|gponform|hnap1|autodiscover|ecp|owa|dana-na|\+cscoe\+|tmui|v2\/_catalog|server-status|server-info|debug\/pprof|telescope|_ignition|elfinder|fckeditor|ckeditor|kindeditor|etc\/passwd|proc\/self)(?:\/|$|\.)/i;

function decodeSafe(input: string) {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function rawRequestPath(rawUrl: string) {
  const scheme = rawUrl.indexOf('://');
  const start = scheme === -1 ? 0 : rawUrl.indexOf('/', scheme + 3);
  if (start === -1) return '/';
  const query = rawUrl.indexOf('?', start);
  const hash = rawUrl.indexOf('#', start);
  const end = query === -1 ? hash : hash === -1 ? query : Math.min(query, hash);
  return end === -1 ? rawUrl.slice(start) : rawUrl.slice(start, end);
}

export function isScraperAgent(userAgent: string | null | undefined) {
  if (!userAgent) return false;
  if (userAgent.length > 512) return true;
  return (
    automatedAgent.test(userAgent) || attackScannerAgent.test(userAgent) || exploitPayload.test(userAgent)
  );
}

export function isAttackScannerAgent(userAgent: string | null | undefined) {
  return !!userAgent && (attackScannerAgent.test(userAgent) || exploitPayload.test(userAgent));
}

export function isScannerPath(pathname: string, rawUrl?: string) {
  if (rawUrl && rawTraversal.test(rawRequestPath(rawUrl))) return true;
  if (rawTraversal.test(pathname) || exploitPayload.test(pathname)) return true;
  if (pathname.startsWith('/_app/immutable/')) return false;
  if (/^\/\.well-known\/web-app-origin-association\/?$/.test(pathname)) return false;
  if (/\/\.[a-z0-9_]/i.test(pathname)) return true;
  if (pathname.startsWith('/search/') || pathname.startsWith('/usearch/')) return false;
  return scannerPrefix.test(pathname) || scannerExtension.test(pathname);
}

export function hasScannerSignature(request: Request, url: URL) {
  if (isScannerPath(url.pathname, request.url)) return true;
  for (const name of scannerHeaderNames) {
    if (request.headers.has(name)) return true;
  }
  for (const name of ['user-agent', 'referer', 'origin', 'x-forwarded-for']) {
    const value = request.headers.get(name);
    if (value && exploitPayload.test(value)) return true;
  }
  if (url.search) {
    if (exploitPayload.test(url.search)) return true;
    if (
      !url.pathname.startsWith('/search/') &&
      !url.pathname.startsWith('/usearch/') &&
      url.pathname !== '/open' &&
      queryExploitPayload.test(decodeSafe(url.search))
    ) {
      return true;
    }
  }
  return false;
}
