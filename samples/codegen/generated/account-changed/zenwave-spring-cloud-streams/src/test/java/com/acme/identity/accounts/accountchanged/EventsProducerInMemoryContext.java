package com.acme.identity.accounts.accountchanged;

@jakarta.annotation.Generated(value = "io.zenwave360.sdk.plugins.SpringCloudStreams3Plugin",
		date = "2023-11-14T22:13:20.000Z")
public class EventsProducerInMemoryContext {

	private InMemoryDefaultServiceEventsProducer inMemoryDefaultServiceEventsProducer = new InMemoryDefaultServiceEventsProducer();

	public InMemoryDefaultServiceEventsProducer defaultServiceEventsProducer() {
		return inMemoryDefaultServiceEventsProducer;
	}

}
