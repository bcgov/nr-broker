# Broker administrator (role "admin"): allowed to perform every global action.
package broker.global.broker_admin

import data.broker.global.catalog

allow_all := true

actions := catalog.all
