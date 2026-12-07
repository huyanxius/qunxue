import './workbench-destination.css'

type WorkbenchDestinationArtworkProps = {
  image: string
  title: string
  description: string
  titleAs: 'strong' | 'h2'
}

export function WorkbenchDestinationArtwork({
  image,
  title,
  description,
  titleAs: Title,
}: WorkbenchDestinationArtworkProps) {
  return (
    <>
      <img className="workbench-destination__image" src={image} alt="" aria-hidden="true" />
      <span className="workbench-destination__shade" aria-hidden="true" />
      <span className="workbench-destination__copy">
        <Title className="workbench-destination__title">{title}</Title>
        <small>{description}</small>
      </span>
      <span className="workbench-destination__arrow" aria-hidden="true">↗</span>
    </>
  )
}
