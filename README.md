# Orbit online backup

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jscarp9/orbit-server)

A small Cloudflare Worker that keeps an online copy for [Orbit](https://jscarp9.github.io/orbit/).

* Orbit encrypts every record on the phone before sending it. The key comes from the recovery code, which never leaves the phone, so this server cannot read anything it holds.
* Older versions of each record are kept, and there is no delete.
* It is separate from every other app and shares no storage with them.

Keep the Worker name `orbit-save`. Orbit looks for it by that name.
